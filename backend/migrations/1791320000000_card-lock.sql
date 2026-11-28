-- Up Migration
-- 카드 배치 잠금 (F-15, 2026-11-28 사용자 결정): 잠긴 카드는 위치·회전·크기를 바꿀 수 없다.
-- 내용 수정·삭제는 막지 않고, 보드 멤버 누구나 잠그고 풀 수 있다. 편집 실수 방지용이며 동시 편집 중 임시 점유가 아니다.
ALTER TABLE board_items ADD COLUMN locked BOOLEAN NOT NULL DEFAULT false;

-- Down Migration
ALTER TABLE board_items DROP COLUMN locked;
