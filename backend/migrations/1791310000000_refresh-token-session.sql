-- Up Migration
-- 로그인 세션 id (2026-10-16, Codex b09d327 회신 — 3시간 미사용 로그아웃을 소켓에도 적용).
-- refresh token은 쓸 때마다 바뀌지만 session_id는 로그인할 때 한 번 정해져 그대로 이어진다.
-- access token의 sid 클레임과 같아서, 열린 소켓이 아직 살아 있는 세션인지 확인하는 데 쓴다.
-- 이미 발급된 토큰은 각자 새 세션이 된다.
ALTER TABLE refresh_tokens ADD COLUMN session_id UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE refresh_tokens ALTER COLUMN session_id DROP DEFAULT;
CREATE INDEX refresh_tokens_session_id_idx ON refresh_tokens (session_id);

-- Down Migration
DROP INDEX IF EXISTS refresh_tokens_session_id_idx;
ALTER TABLE refresh_tokens DROP COLUMN IF EXISTS session_id;
