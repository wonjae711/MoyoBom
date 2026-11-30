import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BoardService } from '../boards/service.js';
import { BoardError } from '../boards/types.js';
import { createTestPool, testDatabaseUrl } from '../test/db.js';
import { createArticle, createUser, resetDb } from '../test/fixtures.js';
import { buildTimeline, kstDay } from './service.js';

describe('kstDay', () => {
  it('한국 시간으로 날짜를 나눈다 (UTC 15시 이후는 다음 날)', () => {
    expect(kstDay('2026-11-27T14:59:59Z')).toBe('2026-11-27');
    expect(kstDay('2026-11-27T15:00:00Z')).toBe('2026-11-28');
  });
});

describe.skipIf(!testDatabaseUrl)('F-14 이슈 타임라인 (DB)', () => {
  let pool: pg.Pool;
  let boards: BoardService;
  let owner: string;
  let boardId: string;

  beforeAll(() => {
    pool = createTestPool();
    boards = new BoardService(pool, { tilt: () => 0 });
  });
  beforeEach(async () => {
    await resetDb(pool);
    owner = await createUser(pool, '주인');
    boardId = (await boards.createBoard(owner, '타임라인')).id;
  });
  afterAll(async () => {
    await pool.end();
  });

  /** 발행 시각을 정한 기사 카드 */
  async function articleCard(title: string, publishedAt: string | null) {
    const articleId = await createArticle(pool, title);
    const card = await boards.addItem(boardId, owner, { type: 'article', articleId, x: 0, y: 0 });
    // 발행일이 없는 기사는 링크로 추가한 기사(user_submitted)만 있을 수 있다 (DB 제약)
    await pool.query(
      `UPDATE articles SET published_at = $2, source_type = CASE WHEN $2::timestamptz IS NULL THEN 'user_submitted' ELSE source_type END,
         submitted_by = CASE WHEN $2::timestamptz IS NULL THEN $3::bigint ELSE submitted_by END
       WHERE id = $1`,
      [articleId, publishedAt, owner],
    );
    return card;
  }
  const run = (scope: Parameters<typeof buildTimeline>[1]['scope'] = { kind: 'board' }, userId = owner) =>
    buildTimeline(boards, { boardId, userId, scope });

  it('[수용 기준] 발행 시각 순서로, 한국 시간 날짜와 함께 보여 주고 발행일 미상은 따로 둔다', async () => {
    const late = await articleCard('나중 기사', '2026-11-28T03:00:00Z');
    const undated = await articleCard('날짜 없는 링크 기사', null);
    const early = await articleCard('먼저 기사', '2026-11-27T15:30:00Z');
    await boards.addItem(boardId, owner, { type: 'memo', content: '연결 안 된 메모', x: 0, y: 0 });

    const timeline = await run();
    expect(timeline.entries.map((e) => [e.title, e.day])).toEqual([
      ['먼저 기사', '2026-11-28'],
      ['나중 기사', '2026-11-28'],
    ]);
    expect(timeline.entries.map((e) => e.itemIds)).toEqual([[early.id], [late.id]]);
    expect(timeline.undated.map((e) => [e.title, e.day, e.publishedAt])).toEqual([['날짜 없는 링크 기사', null, null]]);
    expect(timeline.undated[0]!.itemIds).toEqual([undated.id]);
    expect(timeline.skipped).toEqual({ notArticle: 1, missing: 0 });
    expect(timeline.seq).toBe((await boards.getSnapshot(boardId, owner)).board.seq);
  });

  it('[수용 기준] 같은 시각은 기사 id 순으로 매번 같은 순서이고, 같은 기사를 두 번 올리면 한 줄로 합친다', async () => {
    const a = await articleCard('같은 시각 1', '2026-11-28T00:00:00Z');
    const b = await articleCard('같은 시각 2', '2026-11-28T00:00:00Z');
    const again = await boards.addItem(boardId, owner, { type: 'article', articleId: a.articleId!, x: 50, y: 50 });

    const first = await run();
    expect(first.entries.map((e) => e.title)).toEqual(['같은 시각 1', '같은 시각 2']);
    expect(first.entries[0]!.itemIds).toEqual([a.id, again.id]);
    expect((await run()).entries).toEqual(first.entries);
    expect(b.id).toBeDefined();
  });

  it('[수용 기준] 연결선으로 기사에 이은 메모를 그 기사 아래에 보여 준다', async () => {
    const article = await articleCard('기사', '2026-11-28T00:00:00Z');
    const memo = await boards.addItem(boardId, owner, { type: 'memo', content: '이 기사부터 논란 시작', x: 0, y: 0 });
    await boards.addConnection(boardId, owner, memo.id, article.id);

    const timeline = await run({ kind: 'items', itemIds: [article.id, memo.id] });
    expect(timeline.entries[0]!.memos).toEqual([{ itemId: memo.id, content: '이 기사부터 논란 시작' }]);
    expect(timeline.skipped).toEqual({ notArticle: 0, missing: 0 });
  });

  it('범위 밖 기사에만 이어진 메모는 표시되지 않으므로 빠진 카드로 센다 (Codex F-REV-03)', async () => {
    const article = await articleCard('고르지 않은 기사', '2026-11-28T00:00:00Z');
    const memo = await boards.addItem(boardId, owner, { type: 'memo', content: '메모만 골랐음', x: 0, y: 0 });
    await boards.addConnection(boardId, owner, memo.id, article.id);

    const timeline = await run({ kind: 'items', itemIds: [memo.id] });
    expect(timeline.entries).toEqual([]);
    expect(timeline.skipped).toEqual({ notArticle: 1, missing: 0 });
  });

  it('고른 카드만 보여 주고, 그 사이 지워진 카드는 빼고 개수를 알린다', async () => {
    const a = await articleCard('a', '2026-11-28T00:00:00Z');
    const b = await articleCard('b', '2026-11-28T01:00:00Z');
    await articleCard('고르지 않은 기사', '2026-11-28T02:00:00Z');
    await boards.deleteItem(boardId, owner, b.id);

    const timeline = await run({ kind: 'items', itemIds: [a.id, b.id] });
    expect(timeline.entries.map((e) => e.title)).toEqual(['a']);
    expect(timeline.skipped).toEqual({ notArticle: 0, missing: 1 });
  });

  it('AI 이슈 묶음의 카드로 볼 수 있고, 없는 묶음은 not_found', async () => {
    const a = await articleCard('묶음 기사', '2026-11-28T00:00:00Z');
    await articleCard('다른 기사', '2026-11-28T01:00:00Z');
    const { clusters } = await boards.replaceClusters(boardId, owner, [{ title: '이슈', summary: '', x: 0, y: 0, itemIds: [a.id] }]);

    expect((await run({ kind: 'cluster', clusterId: clusters[0]!.id })).entries.map((e) => e.title)).toEqual(['묶음 기사']);
    await expect(run({ kind: 'cluster', clusterId: '999999' })).rejects.toBeInstanceOf(BoardError);
  });

  it('[보안] 멤버가 아니면 보드가 없는 것처럼 거절한다', async () => {
    const outsider = await createUser(pool, '외부인');
    const error = await run({ kind: 'board' }, outsider).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BoardError);
    expect((error as BoardError).code).toBe('not_found');
  });

  it('[수용 기준] 타임라인을 여러 번 만들어도 카드 배치·보드 순번이 바뀌지 않는다 (읽기 전용)', async () => {
    await articleCard('a', '2026-11-28T00:00:00Z');
    const before = await boards.getSnapshot(boardId, owner);
    await run();
    await run();
    expect(await boards.getSnapshot(boardId, owner)).toEqual(before);
  });
});
