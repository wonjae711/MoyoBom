import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import {
  REFRESH_TOKEN_TTL_SECONDS,
  createRefreshToken,
  hashRefreshToken,
  signAccessToken,
} from './tokens.js';
import {
  deleteRefreshToken,
  findLiveSessions,
  findUserById,
  rotateRefreshToken,
  saveRefreshToken,
  upsertSocialUser,
  type Provider,
  type PublicUser,
} from './repository.js';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface AuthResult {
  user: PublicUser;
  tokens: AuthTokens;
}

export interface AuthServiceDeps {
  pool: pg.Pool;
  jwtSecret: string;
  now?: () => Date;
}

export class AuthService {
  private readonly now: () => Date;

  constructor(private readonly deps: AuthServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * refresh token을 새 토큰 쌍으로 바꾼다(회전). 무효하거나 만료됐으면 null.
   * extend: 사용자가 실제로 쓰는 중이라 세션을 3시간 연장할지. 자동 갱신(false)은 access만 새로 받는다
   */
  async refresh(refreshToken: string, options: { extend?: boolean } = {}): Promise<AuthResult | null> {
    const now = this.now();
    const next = createRefreshToken();
    const session = await rotateRefreshToken(this.deps.pool, {
      hash: hashRefreshToken(refreshToken),
      nextHash: next.hash,
      nextExpiresAt: refreshExpiry(now),
      now,
      extend: options.extend ?? true,
    });
    if (!session) return null;
    const user = await findUserById(this.deps.pool, session.userId);
    if (!user) return null;
    const accessToken = await signAccessToken(user.id, session.sessionId, this.deps.jwtSecret, now);
    return { user, tokens: { accessToken, refreshToken: next.token } };
  }

  /** 소셜 로그인: 처음이면 가입, 이미 가입했으면 로그인 */
  async loginWithSocial(input: {
    provider: Exclude<Provider, 'local'>;
    providerId: string;
    nickname: string;
  }): Promise<AuthResult> {
    const user = await upsertSocialUser(this.deps.pool, input);
    return { user, tokens: await this.startSession(user.id) };
  }

  /** 로그아웃: 세션을 끝낸다. 끝낸 세션 id (열린 소켓을 바로 끊는 데 씀), 없던 토큰이면 null */
  async logout(refreshToken: string | undefined): Promise<string | null> {
    return refreshToken ? deleteRefreshToken(this.deps.pool, hashRefreshToken(refreshToken)) : null;
  }

  getUser(userId: string): Promise<PublicUser | null> {
    return findUserById(this.deps.pool, userId);
  }

  /** 아직 살아 있는 세션 id (열린 소켓 확인용 — realtime/auth.ts) */
  liveSessions(sessionIds: string[]): Promise<Set<string>> {
    return findLiveSessions(this.deps.pool, sessionIds, this.now());
  }

  /** 로그인: 새 세션을 열고 첫 토큰 쌍을 발급한다 */
  private async startSession(userId: string): Promise<AuthTokens> {
    const now = this.now();
    const sessionId = randomUUID();
    const refresh = createRefreshToken();
    await saveRefreshToken(this.deps.pool, { userId, sessionId, hash: refresh.hash, expiresAt: refreshExpiry(now) });
    return { accessToken: await signAccessToken(userId, sessionId, this.deps.jwtSecret, now), refreshToken: refresh.token };
  }
}

function refreshExpiry(now: Date): Date {
  return new Date(now.getTime() + REFRESH_TOKEN_TTL_SECONDS * 1000);
}
