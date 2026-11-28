import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

/**
 * access token 15분 / refresh token 3시간 (requirements.md F-07 토큰 정책).
 * refresh는 쓸 때마다 새로 발급(회전)되므로 3시간 동안 사용하지 않으면 로그아웃된다 (2026-10-14 사용자 요청, 이전 14일)
 */
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 3 * 60 * 60;

const ALGORITHM = 'HS256';

function keyOf(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/** sid: 로그인 세션 id (refresh_tokens.session_id) — 열린 소켓이 아직 살아 있는 세션인지 확인할 때 쓴다 */
export async function signAccessToken(
  userId: string,
  sessionId: string,
  secret: string,
  now: Date = new Date(),
): Promise<string> {
  const issuedAt = Math.floor(now.getTime() / 1000);
  return new SignJWT({ sid: sessionId })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(userId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + ACCESS_TOKEN_TTL_SECONDS)
    .sign(keyOf(secret));
}

export interface AccessSession {
  userId: string;
  /** sid가 없는 토큰(2026-10-16 이전 발급)이면 null */
  sessionId: string | null;
}

/** 유효하면 사용자 id와 세션 id, 서명이 틀리거나 만료됐으면 null */
export async function verifyAccessSession(token: string, secret: string): Promise<AccessSession | null> {
  try {
    const { payload } = await jwtVerify(token, keyOf(secret), { algorithms: [ALGORITHM] });
    if (typeof payload.sub !== 'string' || !/^\d+$/.test(payload.sub)) return null;
    return { userId: payload.sub, sessionId: typeof payload.sid === 'string' ? payload.sid : null };
  } catch {
    return null;
  }
}

/** 유효하면 사용자 id, 서명이 틀리거나 만료됐으면 null */
export async function verifyAccessToken(token: string, secret: string): Promise<string | null> {
  return (await verifyAccessSession(token, secret))?.userId ?? null;
}

/** refresh token 원문은 쿠키로만 보내고, DB에는 SHA-256 해시만 저장한다 */
export function createRefreshToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashRefreshToken(token) };
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
