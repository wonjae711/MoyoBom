import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import { createApp } from '../app.js';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '../auth/http.js';
import { AuthService } from '../auth/service.js';
import { verifyAccessSession } from '../auth/tokens.js';
import { TEST_APP_ORIGIN, TEST_JWT_SECRET, fakeBoardDeps, fakeOAuthDeps } from '../test/auth.js';
import { createTestPool, testDatabaseUrl } from '../test/db.js';

/** Set-Cookie 헤더에서 이름=값과 속성들을 꺼낸다 */
function cookieOf(res: request.Response, name: string): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  return raw?.find((c) => c.startsWith(`${name}=`));
}

describe.skipIf(!testDatabaseUrl)('인증 API (DB)', () => {
  let pool: pg.Pool;
  let service: AuthService;
  let app: ReturnType<typeof createApp>;
  /** 로그아웃으로 끝난 세션 (onSessionEnded 기록) */
  let ended: string[];

  /** 카카오로 로그인한 상태의 쿠키 (소셜 콜백이 심어 주는 것과 같다) */
  async function session(providerId = '42') {
    const { tokens } = await service.loginWithSocial({ provider: 'kakao', providerId, nickname: '기자' });
    return { access: `${ACCESS_COOKIE}=${tokens.accessToken}`, refresh: `${REFRESH_COOKIE}=${tokens.refreshToken}` };
  }

  beforeAll(() => {
    pool = createTestPool();
  });
  beforeEach(async () => {
    await pool.query('TRUNCATE users, refresh_tokens RESTART IDENTITY CASCADE');
    service = new AuthService({ pool, jwtSecret: TEST_JWT_SECRET });
    ended = [];
    app = createApp({
      checkDb: async () => true,
      articles: { listFeed: async () => ({ articles: [], nextCursor: null, collectedCursor: null }) },
      auth: {
        auth: service,
        jwtSecret: TEST_JWT_SECRET,
        cookies: { secure: false },
        liveSessions: (ids) => service.liveSessions(ids),
        onSessionEnded: (sid) => void ended.push(sid),
      },
      oauth: fakeOAuthDeps(),
      boards: fakeBoardDeps(),
      appOrigin: TEST_APP_ORIGIN,
    });
  });
  afterAll(async () => {
    await pool.end();
  });

  it('이메일 가입·로그인 API는 없다 (2026-10-06 소셜 로그인만 남김)', async () => {
    const body = { email: 'reporter@example.com', password: 'correct-horse-9', nickname: '기자' };
    expect((await request(app).post('/api/auth/signup').send(body)).status).toBe(404);
    expect((await request(app).post('/api/auth/login').send(body)).status).toBe(404);
    const { rows } = await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'users'`);
    expect(rows.map((r: { column_name: string }) => r.column_name)).not.toContain('password_hash');
  });

  describe('로그인 유지·로그아웃', () => {
    it('[수용 기준] 로그인하지 않으면 보호된 API(피드·내 정보)에 접근할 수 없다', async () => {
      expect((await request(app).get('/api/auth/me')).status).toBe(401);
      expect((await request(app).get('/api/articles')).status).toBe(401);
    });

    it('로그인한 쿠키로 내 정보와 피드를 볼 수 있다', async () => {
      const { access } = await session();
      const me = await request(app).get('/api/auth/me').set('Cookie', access);
      expect(me.status).toBe(200);
      expect(me.body.user).toMatchObject({ nickname: '기자', provider: 'kakao' });
      expect((await request(app).get('/api/articles').set('Cookie', access)).status).toBe(200);
    });

    it('refresh token은 한 번 쓰면 새 토큰으로 바뀌고, 예전 토큰은 다시 쓸 수 없다', async () => {
      const { refresh: oldRefresh } = await session();
      const first = await request(app).post('/api/auth/refresh').set('Cookie', oldRefresh);
      expect(first.status).toBe(200);
      expect(JSON.stringify(first.body)).not.toMatch(/token/i); // 토큰은 httpOnly 쿠키로만
      const newRefresh = cookieOf(first, 'refresh_token')!.split(';')[0]!;
      expect(newRefresh).not.toBe(oldRefresh);

      expect((await request(app).post('/api/auth/refresh').set('Cookie', oldRefresh)).status).toBe(401);
      expect((await request(app).post('/api/auth/refresh').set('Cookie', newRefresh)).status).toBe(200);
    });

    it('만료된 refresh token은 거절한다', async () => {
      const { refresh } = await session();
      await pool.query("UPDATE refresh_tokens SET expires_at = now() - interval '1 second'");
      expect((await request(app).post('/api/auth/refresh').set('Cookie', refresh)).status).toBe(401);
    });

    it('3시간 동안 쓰지 않으면 로그아웃된다 — refresh 쿠키·DB 만료가 3시간이고, 갱신할 때마다 새 3시간이 시작된다', async () => {
      const { refresh } = await session();
      const expiresIn = async () =>
        (await pool.query<{ s: number }>('SELECT extract(epoch FROM max(expires_at) - now())::int AS s FROM refresh_tokens')).rows[0]!.s;
      expect(await expiresIn()).toBeGreaterThan(3 * 3600 - 60);
      expect(await expiresIn()).toBeLessThanOrEqual(3 * 3600);

      await pool.query("UPDATE refresh_tokens SET expires_at = now() + interval '1 minute'"); // 거의 3시간이 지난 상태
      const renewed = await request(app).post('/api/auth/refresh').set('Cookie', refresh);
      expect(renewed.status).toBe(200);
      expect(cookieOf(renewed, 'refresh_token')).toMatch(/Max-Age=10800/);
      expect(await expiresIn()).toBeGreaterThan(3 * 3600 - 60);
    });

    it('갱신해도 로그인 세션 id는 그대로 이어지고, 로그인마다 새 세션이 열린다', async () => {
      const sessionOf = async (cookie: string) =>
        (await verifyAccessSession(cookie.split('=')[1]!.split(';')[0]!, TEST_JWT_SECRET))!.sessionId!;
      const { access, refresh } = await session();
      const renewed = await request(app).post('/api/auth/refresh').set('Cookie', refresh);
      const sid = await sessionOf(access);
      expect(await sessionOf(cookieOf(renewed, 'access_token')!)).toBe(sid);
      expect(await sessionOf((await session()).access)).not.toBe(sid);
    });

    it('살아 있는 세션만 돌려준다 — 3시간 미사용(만료)·로그아웃한 세션은 빠진다', async () => {
      const sidOf = async (access: string) => (await verifyAccessSession(access.split('=')[1]!, TEST_JWT_SECRET))!.sessionId!;
      const live = await session('1');
      const idle = await session('2');
      const loggedOut = await session('3');
      await pool.query(
        "UPDATE refresh_tokens SET expires_at = now() - interval '1 second' WHERE session_id = $1",
        [await sidOf(idle.access)],
      );
      await request(app).post('/api/auth/logout').set('Cookie', loggedOut.refresh);

      const ids = await Promise.all([live, idle, loggedOut].map((s) => sidOf(s.access)));
      expect(await service.liveSessions(ids)).toEqual(new Set([ids[0]]));
      expect(await service.liveSessions([])).toEqual(new Set());
    });

    it('만료된 refresh token으로 갱신을 시도하면 그 행을 지운다', async () => {
      const { refresh } = await session();
      await pool.query("UPDATE refresh_tokens SET expires_at = now() - interval '1 second'");
      await request(app).post('/api/auth/refresh').set('Cookie', refresh);
      expect((await pool.query('SELECT count(*)::int AS n FROM refresh_tokens')).rows[0]).toEqual({ n: 0 });
    });

    describe('실제 활동 기준 3시간 (2026-10-16 사용자 결정)', () => {
      const expiresIn = async () =>
        (await pool.query<{ s: number }>('SELECT extract(epoch FROM max(expires_at) - now())::int AS s FROM refresh_tokens')).rows[0]!.s;
      const sidOf = async (access: string) =>
        (await verifyAccessSession(access.split('=')[1]!.split(';')[0]!, TEST_JWT_SECRET))!.sessionId!;

      it('자동 갱신({activity:false})은 access만 새로 주고 세션 만료 시각은 연장하지 않는다', async () => {
        const { refresh } = await session();
        await pool.query("UPDATE refresh_tokens SET expires_at = now() + interval '5 minutes'");
        const renewed = await request(app).post('/api/auth/refresh').set('Cookie', refresh).send({ activity: false });
        expect(renewed.status).toBe(200);
        expect(cookieOf(renewed, 'access_token')).toBeDefined();
        expect(await expiresIn()).toBeLessThanOrEqual(5 * 60);

        // 본문이 없거나 activity:true면 사용자 활동 — 새 3시간
        const next = cookieOf(renewed, 'refresh_token')!.split(';')[0]!;
        expect((await request(app).post('/api/auth/refresh').set('Cookie', next).send({ activity: true })).status).toBe(200);
        expect(await expiresIn()).toBeGreaterThan(3 * 3600 - 60);
      });

      it('끝난 세션은 활동 갱신으로도 되살아나지 않는다 — 다시 로그인해야 한다', async () => {
        const { refresh } = await session();
        await pool.query("UPDATE refresh_tokens SET expires_at = now() - interval '1 second'");
        expect((await request(app).post('/api/auth/refresh').set('Cookie', refresh).send({ activity: true })).status).toBe(401);
        expect((await request(app).post('/api/auth/refresh').set('Cookie', refresh)).status).toBe(401);
      });

      it('[보안] access token(15분)이 남아 있어도 끝난 세션이면 보호된 API는 401', async () => {
        const idle = await session('1');
        const loggedOut = await session('2');
        await pool.query("UPDATE refresh_tokens SET expires_at = now() - interval '1 second' WHERE session_id = $1", [
          await sidOf(idle.access),
        ]);
        await request(app).post('/api/auth/logout').set('Cookie', loggedOut.refresh);
        for (const { access } of [idle, loggedOut]) {
          expect((await request(app).get('/api/articles').set('Cookie', access)).status).toBe(401);
          expect((await request(app).get('/api/auth/me').set('Cookie', access)).status).toBe(401);
        }
      });

      it('세션 id(sid)가 없는 예전 access token은 401 — 화면이 갱신해 sid가 있는 토큰을 받는다', async () => {
        const { refresh } = await session();
        const now = Math.floor(Date.now() / 1000);
        const legacy = await new SignJWT({})
          .setProtectedHeader({ alg: 'HS256' })
          .setSubject('1')
          .setIssuedAt(now)
          .setExpirationTime(now + 600)
          .sign(new TextEncoder().encode(TEST_JWT_SECRET));
        expect((await request(app).get('/api/articles').set('Cookie', `${ACCESS_COOKIE}=${legacy}`)).status).toBe(401);
        const renewed = await request(app).post('/api/auth/refresh').set('Cookie', refresh);
        const access = cookieOf(renewed, 'access_token')!.split(';')[0]!;
        expect((await request(app).get('/api/articles').set('Cookie', access)).status).toBe(200);
      });

      it('로그아웃하면 끝난 세션 id를 알려 열린 소켓을 바로 끊게 한다', async () => {
        const { access, refresh } = await session();
        await request(app).post('/api/auth/logout').set('Cookie', refresh);
        expect(ended).toEqual([await sidOf(access)]);
        await request(app).post('/api/auth/logout').set('Cookie', refresh); // 이미 끝난 토큰은 알리지 않음
        expect(ended).toHaveLength(1);
      });
    });

    it('로그아웃하면 refresh token이 폐기되고 쿠키가 지워진다', async () => {
      const { refresh } = await session();
      const logout = await request(app).post('/api/auth/logout').set('Cookie', refresh);
      expect(logout.status).toBe(204);
      expect(cookieOf(logout, 'access_token')).toMatch(/Expires=Thu, 01 Jan 1970/);
      expect((await request(app).post('/api/auth/refresh').set('Cookie', refresh)).status).toBe(401);
    });
  });

  describe('소셜 로그인 사용자', () => {
    it('같은 카카오 계정은 두 번째 로그인 때 새로 가입되지 않고, 바꾼 닉네임도 덮어쓰지 않는다', async () => {
      const first = await service.loginWithSocial({ provider: 'kakao', providerId: '42', nickname: '홍길동' });
      await pool.query("UPDATE users SET nickname = '새이름' WHERE id = $1", [first.user.id]);
      const second = await service.loginWithSocial({ provider: 'kakao', providerId: '42', nickname: '홍길동' });

      expect(second.user).toEqual({ id: first.user.id, email: null, nickname: '새이름', provider: 'kakao' });
      const { rows } = await pool.query('SELECT count(*)::int AS n FROM users');
      expect(rows[0]).toEqual({ n: 1 });
    });
  });

  describe('[보안] CSRF 방지', () => {
    it('다른 사이트(Origin)에서 보낸 인증 요청은 거절한다', async () => {
      const { refresh } = await session();
      const res = await request(app).post('/api/auth/logout').set('Origin', 'https://evil.example').set('Cookie', refresh);
      expect(res.status).toBe(403);
      expect((await request(app).post('/api/auth/refresh').set('Cookie', refresh)).status).toBe(200); // 폐기되지 않음
    });

    it('우리 화면 주소에서 온 요청은 통과한다', async () => {
      const { refresh } = await session();
      expect((await request(app).post('/api/auth/refresh').set('Origin', TEST_APP_ORIGIN).set('Cookie', refresh)).status).toBe(200);
    });
  });
});
