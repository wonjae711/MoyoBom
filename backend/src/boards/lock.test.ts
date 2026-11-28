import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestPool, testDatabaseUrl } from '../test/db.js';
import { createUser, resetDb } from '../test/fixtures.js';
import { BoardService, MAX_GROUP_ITEMS } from './service.js';
import { BoardError } from './types.js';

async function expectBoardError(promise: Promise<unknown>, code: BoardError['code']) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(BoardError);
  expect((error as BoardError).code).toBe(code);
}

describe.skipIf(!testDatabaseUrl)('F-15 카드 배치 잠금·함께 옮기기 (DB)', () => {
  let pool: pg.Pool;
  let boards: BoardService;
  let owner: string;
  let editor: string;
  let outsider: string;
  let boardId: string;

  beforeAll(() => {
    pool = createTestPool();
    boards = new BoardService(pool, { tilt: () => 0 });
  });
  beforeEach(async () => {
    await resetDb(pool);
    owner = await createUser(pool, '주인');
    editor = await createUser(pool, '편집자');
    outsider = await createUser(pool, '외부인');
    const board = await boards.createBoard(owner, '잠금 시험');
    const { token } = await boards.getInvite(board.id, owner);
    await boards.acceptInvite(token, editor);
    boardId = board.id;
  });
  afterAll(async () => {
    await pool.end();
  });

  const memo = (content: string, x = 0, y = 0) => boards.addItem(boardId, owner, { type: 'memo', content, x, y });
  const snapshotItem = async (id: string) => (await boards.getSnapshot(boardId, owner)).items.find((i) => i.id === id)!;

  describe('잠금', () => {
    it('[수용 기준] 보드 멤버 누구나 잠그고 풀 수 있고, 잠금 상태는 다시 들어와도(스냅샷) 그대로다', async () => {
      const card = await memo('완성한 배치');
      const [locked] = await boards.setLocked(boardId, editor, [card.id], true);
      expect(locked).toMatchObject({ id: card.id, locked: true });
      expect(locked!.version).toBeGreaterThan(card.version);
      expect((await snapshotItem(card.id)).locked).toBe(true);

      // 잠근 사람이 아니어도(주인이 아니어도) 풀 수 있다 — 2026-11-28 사용자 결정
      await boards.setLocked(boardId, owner, [card.id], false);
      await boards.setLocked(boardId, editor, [card.id], true);
      const [unlocked] = await boards.setLocked(boardId, owner, [card.id], false);
      expect(unlocked!.locked).toBe(false);
    });

    it('[수용 기준] 잠긴 카드는 서버가 이동·회전·크기 변경을 거절하고, 내용 수정·삭제는 된다', async () => {
      const card = await memo('메모', 10, 20);
      await boards.setLocked(boardId, owner, [card.id], true);
      await expectBoardError(boards.moveItem(boardId, editor, card.id, { x: 99, y: 99 }), 'locked');
      await expectBoardError(boards.moveItem(boardId, editor, card.id, { x: 10, y: 20, rotation: 30 }), 'locked');
      await expectBoardError(boards.moveItem(boardId, editor, card.id, { x: 10, y: 20, scale: 2 }), 'locked');
      expect(await snapshotItem(card.id)).toMatchObject({ x: 10, y: 20, rotation: 0, scale: 1 });

      expect((await boards.updateMemo(boardId, editor, card.id, '고친 메모')).content).toBe('고친 메모');
      await boards.deleteItem(boardId, editor, card.id);
      await expectBoardError(boards.moveItem(boardId, editor, card.id, { x: 1, y: 1 }), 'not_found');
    });

    it('[예외] 하나라도 이미 삭제된 카드가 섞이면 전체를 거절하고 아무것도 잠그지 않는다', async () => {
      const a = await memo('a');
      const b = await memo('b');
      await boards.deleteItem(boardId, owner, b.id);
      await expectBoardError(boards.setLocked(boardId, editor, [a.id, b.id], true), 'not_found');
      expect((await snapshotItem(a.id)).locked).toBe(false);
    });

    it('[보안] 멤버가 아니면 잠글 수 없고, 다른 보드의 카드 id로도 잠글 수 없다', async () => {
      const card = await memo('a');
      await expectBoardError(boards.setLocked(boardId, outsider, [card.id], true), 'not_found');
      const other = await boards.createBoard(outsider, '남의 보드');
      await expectBoardError(boards.setLocked(other.id, outsider, [card.id], true), 'not_found');
      expect((await snapshotItem(card.id)).locked).toBe(false);
    });

    it('[예외] 카드 수가 0이거나 한 번에 다룰 수 있는 수를 넘으면 거절한다', async () => {
      await expectBoardError(boards.setLocked(boardId, owner, [], true), 'invalid');
      const many = Array.from({ length: MAX_GROUP_ITEMS + 1 }, (_, i) => String(i + 1));
      await expectBoardError(boards.setLocked(boardId, owner, many, true), 'invalid');
      await expectBoardError(boards.moveItems(boardId, owner, many, { dx: 1, dy: 1 }), 'invalid');
    });
  });

  describe('여러 카드 함께 옮기기', () => {
    it('[수용 기준] 같은 거리만큼 옮겨 서로의 위치 관계를 유지하고, 쌓인 순서를 지킨 채 맨 위로 올라온다', async () => {
      const a = await memo('a', 0, 0);
      const b = await memo('b', 100, 50);
      const top = await memo('위에 있던 카드', 500, 500);
      const moved = await boards.moveItems(boardId, editor, [b.id, a.id], { dx: 30, dy: -10 });
      expect(moved.map((i) => [i.id, i.x, i.y])).toEqual([
        [a.id, 30, -10],
        [b.id, 130, 40],
      ]);
      // 한 번의 변경 — 두 카드가 같은 순번
      expect(new Set(moved.map((i) => i.version)).size).toBe(1);
      const zs = Object.fromEntries((await boards.getSnapshot(boardId, owner)).items.map((i) => [i.id, i.zIndex]));
      expect(zs[a.id]!).toBeGreaterThan(zs[top.id]!);
      expect(zs[b.id]!).toBeGreaterThan(zs[a.id]!);
    });

    it('[수용 기준] 잠긴 카드가 섞이면 전체를 거절하고 아무 카드도 움직이지 않는다 (부분 저장 없음)', async () => {
      const a = await memo('a', 0, 0);
      const b = await memo('b', 100, 0);
      await boards.setLocked(boardId, owner, [b.id], true);
      await expectBoardError(boards.moveItems(boardId, editor, [a.id, b.id], { dx: 50, dy: 50 }), 'locked');
      expect(await snapshotItem(a.id)).toMatchObject({ x: 0, y: 0 });
      expect(await snapshotItem(b.id)).toMatchObject({ x: 100, y: 0 });
    });

    it('[수용 기준] 함께 옮기는 중 다른 사람이 한 장을 지웠으면 전체를 거절한다', async () => {
      const a = await memo('a', 0, 0);
      const b = await memo('b', 100, 0);
      await boards.deleteItem(boardId, owner, b.id);
      await expectBoardError(boards.moveItems(boardId, editor, [a.id, b.id], { dx: 50, dy: 50 }), 'not_found');
      expect(await snapshotItem(a.id)).toMatchObject({ x: 0, y: 0 });
    });

    it('[수용 기준] 잠금과 함께 옮기기가 동시에 들어와도 둘 중 하나의 순서로만 처리된다 (잠긴 뒤 옮겨지는 일 없음)', async () => {
      for (let round = 0; round < 5; round++) {
        const a = await memo(`a${round}`, 0, 0);
        const b = await memo(`b${round}`, 100, 0);
        const [lock, move] = await Promise.allSettled([
          boards.setLocked(boardId, owner, [b.id], true),
          boards.moveItems(boardId, editor, [a.id, b.id], { dx: 10, dy: 0 }),
        ]);
        expect(lock.status).toBe('fulfilled');
        const finalB = await snapshotItem(b.id);
        if (move.status === 'fulfilled') {
          // 옮기기가 먼저 커밋됐다 — 잠금의 순번이 더 크다
          expect(finalB.x).toBe(110);
          expect((lock as PromiseFulfilledResult<{ version: number }[]>).value[0]!.version).toBeGreaterThan(move.value[0]!.version);
        } else {
          expect(finalB.x).toBe(100);
          expect((await snapshotItem(a.id)).x).toBe(0);
        }
      }
    });

    it('[보안] 멤버가 아니면 옮길 수 없다', async () => {
      const a = await memo('a');
      await expectBoardError(boards.moveItems(boardId, outsider, [a.id], { dx: 1, dy: 1 }), 'not_found');
    });
  });

  describe('AI 자동 정렬·원래대로는 잠금을 존중한다', () => {
    it('잠긴 카드는 자동 정렬로 옮기지 않고, 원래대로에서도 건드리지 않는다', async () => {
      const a = await memo('a', 0, 0);
      const b = await memo('b', 700, 700);
      const { clusters } = await boards.replaceClusters(boardId, owner, [
        { title: '이슈', summary: '', x: 1000, y: 1000, itemIds: [a.id, b.id] },
      ]);
      await boards.setLocked(boardId, owner, [b.id], true);
      const arranged = await boards.arrangeCluster(boardId, editor, clusters[0]!.id);
      expect(arranged.map((i) => i.id)).toEqual([a.id]);
      expect(await snapshotItem(b.id)).toMatchObject({ x: 700, y: 700 });

      const restored = await boards.restoreCluster(boardId, editor, clusters[0]!.id);
      expect(restored.map((i) => [i.id, i.x, i.y])).toEqual([[a.id, 0, 0]]);
      expect(await snapshotItem(b.id)).toMatchObject({ x: 700, y: 700 });
    });
  });
});
