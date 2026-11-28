import type pg from 'pg';

/** 'local'은 2026-10-06에 없앤 이메일 가입의 예전 계정 (더 이상 로그인할 수 없다) */
export type Provider = 'local' | 'kakao' | 'naver';

/** 화면에 내려주는 사용자 정보 */
export interface PublicUser {
  id: string;
  email: string | null;
  nickname: string;
  provider: Provider;
}

interface UserRow {
  id: string;
  email: string | null;
  nickname: string;
  provider: Provider;
}

function toPublicUser(row: UserRow): PublicUser {
  return { id: row.id, email: row.email, nickname: row.nickname, provider: row.provider };
}

export async function upsertSocialUser(
  pool: pg.Pool,
  input: { provider: Exclude<Provider, 'local'>; providerId: string; nickname: string },
): Promise<PublicUser> {
  const { rows } = await pool.query<UserRow>(
    `INSERT INTO users (provider, provider_id, nickname)
     VALUES ($1, $2, $3)
     ON CONFLICT (provider, provider_id) WHERE provider_id IS NOT NULL
       DO UPDATE SET updated_at = now()
     RETURNING id, email, nickname, provider`,
    [input.provider, input.providerId, input.nickname],
  );
  return toPublicUser(rows[0]!);
}

export async function findUserById(pool: pg.Pool, id: string): Promise<PublicUser | null> {
  const { rows } = await pool.query<UserRow>(
    'SELECT id, email, nickname, provider FROM users WHERE id = $1',
    [id],
  );
  return rows[0] ? toPublicUser(rows[0]) : null;
}

export async function saveRefreshToken(
  pool: pg.Pool,
  input: { userId: string; sessionId: string; hash: string; expiresAt: Date },
): Promise<void> {
  await pool.query(
    'INSERT INTO refresh_tokens (user_id, session_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
    [input.userId, input.sessionId, input.hash, input.expiresAt],
  );
}

/**
 * refresh token을 새 것으로 바꾼다(회전). 유효하면 주인의 user id와 세션 id, 없거나 만료됐으면 null.
 * 한 문장의 UPDATE라 같은 토큰으로 동시에 두 번 갱신해도 한쪽만 성공하고,
 * 세션 행이 잠깐이라도 사라지는 순간이 없어 소켓 세션 확인이 회전 도중에 끊는 일이 없다.
 * extend가 false면(사용자 활동이 아닌 자동 갱신) 세션 만료 시각은 그대로 둔다.
 * 만료 확인과 갱신이 같은 문장이라, 이미 끝난 세션은 되살아나지 않는다. 만료된 토큰은 지운다.
 */
export async function rotateRefreshToken(
  pool: pg.Pool,
  input: { hash: string; nextHash: string; nextExpiresAt: Date; now: Date; extend: boolean },
): Promise<{ userId: string; sessionId: string } | null> {
  const { rows } = await pool.query<{ user_id: string; session_id: string }>(
    `UPDATE refresh_tokens
     SET token_hash = $2, expires_at = CASE WHEN $5 THEN $3 ELSE expires_at END
     WHERE token_hash = $1 AND expires_at > $4
     RETURNING user_id, session_id`,
    [input.hash, input.nextHash, input.nextExpiresAt, input.now, input.extend],
  );
  const row = rows[0];
  if (row) return { userId: row.user_id, sessionId: row.session_id };
  await deleteRefreshToken(pool, input.hash);
  return null;
}

/** 주어진 세션 중 refresh token이 아직 만료되지 않은(로그아웃·3시간 미사용이 아닌) 세션 */
export async function findLiveSessions(pool: pg.Pool, sessionIds: string[], now: Date): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const { rows } = await pool.query<{ session_id: string }>(
    'SELECT DISTINCT session_id FROM refresh_tokens WHERE session_id = ANY($1::uuid[]) AND expires_at > $2',
    [sessionIds, now],
  );
  return new Set(rows.map((row) => row.session_id));
}

/** refresh token을 지운다. 지운 토큰의 세션 id (없던 토큰이면 null) */
export async function deleteRefreshToken(pool: pg.Pool, hash: string): Promise<string | null> {
  const { rows } = await pool.query<{ session_id: string }>(
    'DELETE FROM refresh_tokens WHERE token_hash = $1 RETURNING session_id',
    [hash],
  );
  return rows[0]?.session_id ?? null;
}
