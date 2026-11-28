import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCESS_COOKIE } from '../auth/http.js';
import { TEST_APP_ORIGIN, TEST_JWT_SECRET, authCookie } from '../test/auth.js';
import { ACCESS_TOKEN_TTL_SECONDS } from '../auth/tokens.js';
import { SESSION_EXPIRED_EVENT, UNAUTHORIZED, attachSocketAuth, endSocketSession, startSocketSessionCheck } from './auth.js';
import { SignJWT } from 'jose';

describe('소켓 연결 인증', () => {
  let http: HttpServer;
  let io: Server;
  let url: string;
  const clients: Socket[] = [];
  /** 연결할 때 살아 있다고 볼 세션 (null이면 전부 살아 있음) */
  let liveIds: Set<string> | null;

  beforeEach(async () => {
    liveIds = null;
    http = createServer();
    io = new Server(http);
    attachSocketAuth(io, {
      jwtSecret: TEST_JWT_SECRET,
      appOrigin: TEST_APP_ORIGIN,
      liveSessions: async (ids) => new Set(ids.filter((id) => !liveIds || liveIds.has(id))),
    });
    io.on('connection', (socket) => socket.emit('hello', socket.data.userId));
    await new Promise<void>((resolve) => http.listen(0, resolve));
    url = `http://localhost:${(http.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    clients.splice(0).forEach((socket) => socket.disconnect());
    await new Promise<void>((resolve) => io.close(() => resolve()));
  });

  /** 연결되면 서버가 알려준 userId, 거절되면 에러 메시지 */
  function tryConnect(headers: Record<string, string>): Promise<{ userId?: string; error?: string }> {
    const socket = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: headers });
    clients.push(socket);
    return new Promise((resolve) => {
      socket.once('hello', (userId: string) => resolve({ userId }));
      socket.once('connect_error', (error) => resolve({ error: error.message }));
    });
  }

  it('[수용 기준] 로그인 쿠키 없이 연결하면 거부한다', async () => {
    expect(await tryConnect({})).toEqual({ error: UNAUTHORIZED });
  });

  it('유효한 access token 쿠키가 있으면 연결되고 사용자 id를 알 수 있다', async () => {
    expect(await tryConnect({ Cookie: await authCookie('7'), Origin: TEST_APP_ORIGIN })).toEqual({ userId: '7' });
  });

  it('만료된 토큰으로는 연결할 수 없다', async () => {
    const expired = await authCookie('7', new Date(Date.now() - (ACCESS_TOKEN_TTL_SECONDS + 5) * 1000));
    expect(await tryConnect({ Cookie: expired })).toEqual({ error: UNAUTHORIZED });
  });

  it('세션 id(sid)가 없는 예전 토큰으로는 연결할 수 없다 — 갱신해 새 토큰으로 다시 연결해야 한다', async () => {
    const now = Math.floor(Date.now() / 1000);
    const legacy = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('7')
      .setIssuedAt(now)
      .setExpirationTime(now + ACCESS_TOKEN_TTL_SECONDS)
      .sign(new TextEncoder().encode(TEST_JWT_SECRET));
    expect(await tryConnect({ Cookie: `${ACCESS_COOKIE}=${legacy}` })).toEqual({ error: UNAUTHORIZED });
  });

  it('끝난 세션(로그아웃·3시간 미사용)의 토큰으로는 access token이 남아 있어도 연결할 수 없다', async () => {
    liveIds = new Set(['00000000-0000-4000-8000-00000000000b']);
    const ended = await authCookie('7', undefined, '00000000-0000-4000-8000-00000000000a');
    const alive = await authCookie('8', undefined, '00000000-0000-4000-8000-00000000000b');
    expect(await tryConnect({ Cookie: ended })).toEqual({ error: UNAUTHORIZED });
    expect(await tryConnect({ Cookie: alive })).toEqual({ userId: '8' });
  });

  it('[보안] 다른 사이트에서 연 연결은 쿠키가 있어도 거부한다', async () => {
    expect(await tryConnect({ Cookie: await authCookie('7'), Origin: 'https://evil.example' })).toEqual({
      error: UNAUTHORIZED,
    });
  });

  describe('열린 소켓의 세션 확인 (3시간 미사용·로그아웃)', () => {
    /** 연결된 소켓과, session:expired를 받거나 끊긴 이유 */
    async function connected(userId: string, sessionId: string) {
      const socket = connect(url, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
        extraHeaders: { Cookie: await authCookie(userId, undefined, sessionId) },
      });
      clients.push(socket);
      const events: string[] = [];
      socket.on(SESSION_EXPIRED_EVENT, () => events.push('expired'));
      socket.on('disconnect', (reason) => events.push(reason));
      await new Promise<void>((resolve) => socket.once('hello', () => resolve()));
      return { socket, events };
    }
    const until = async (cond: () => boolean) => {
      for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
    };

    it('[수용 기준] 세션이 끝난 소켓은 session:expired를 받고 끊기며, 살아 있는 세션의 소켓은 그대로다', async () => {
      const ended = await connected('7', '00000000-0000-4000-8000-00000000000a');
      const alive = await connected('8', '00000000-0000-4000-8000-00000000000b');
      const asked: string[][] = [];
      const sessions = startSocketSessionCheck(io, {
        liveSessions: async (ids) => {
          asked.push([...ids].sort());
          return new Set(['00000000-0000-4000-8000-00000000000b']);
        },
        intervalMs: 60_000,
      });
      await sessions.check();
      sessions.stop();
      await until(() => ended.events.length >= 2);

      expect(asked).toEqual([['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b']]);
      expect(ended.events).toEqual(['expired', 'io server disconnect']);
      expect(alive.socket.connected).toBe(true);
      expect(alive.events).toEqual([]);
    });

    it('로그아웃하면 그 세션의 소켓만 주기 확인을 기다리지 않고 바로 끊긴다', async () => {
      const mine = await connected('7', '00000000-0000-4000-8000-00000000000a');
      const otherTab = await connected('7', '00000000-0000-4000-8000-00000000000a');
      const otherDevice = await connected('7', '00000000-0000-4000-8000-00000000000c');
      endSocketSession(io, '00000000-0000-4000-8000-00000000000a');
      await until(() => mine.events.length >= 2 && otherTab.events.length >= 2);
      expect(mine.events).toEqual(['expired', 'io server disconnect']);
      expect(otherTab.events).toEqual(['expired', 'io server disconnect']);
      expect(otherDevice.socket.connected).toBe(true);
    });

    it('세션 확인이 실패하면(DB 오류) 끊지 않는다', async () => {
      const client = await connected('7', '00000000-0000-4000-8000-00000000000a');
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const sessions = startSocketSessionCheck(io, {
        liveSessions: async () => {
          throw new Error('db down');
        },
      });
      await sessions.check();
      sessions.stop();
      expect(client.socket.connected).toBe(true);
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });
  });
});
