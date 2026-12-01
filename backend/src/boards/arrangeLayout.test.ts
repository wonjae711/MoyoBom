import { describe, expect, it } from 'vitest';
import { arrangeLayout, cardBox, clusterBox, type Box, type LayoutCard } from './arrangeLayout.js';

type Placed = LayoutCard & { x: number; y: number };
const article = (x = 0, y = 0, hasImage = true, scale = 1): Placed => ({ type: 'article', scale, hasImage, x, y });
const boxes = (cards: Placed[], pos: { x: number; y: number }[]) => cards.map((c, i) => cardBox({ ...c, ...pos[i]! }));
const hit = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const center = (b: Box) => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });

describe('[F-08] 자동 정렬 배치 — 이슈 카드 둘레로 모으기', () => {
  const cluster = { x: 0, y: 0 };

  it('사진 있는 기사·큰 카드도 서로, 그리고 이슈 카드와 겹치지 않는다', () => {
    const cards: Placed[] = [
      article(), article(0, 0, false), article(0, 0, true, 1.5), { type: 'photo', scale: 1, hasImage: false, x: 0, y: 0 },
      article(), { type: 'memo', scale: 2, hasImage: false, x: 0, y: 0 }, article(), article(), article(), article(),
    ];
    const b = boxes(cards, arrangeLayout(cluster, cards));
    for (let i = 0; i < b.length; i++) {
      expect(hit(b[i]!, clusterBox(cluster))).toBe(false);
      for (let j = i + 1; j < b.length; j++) expect(hit(b[i]!, b[j]!)).toBe(false);
    }
  });

  it('카드가 이슈 카드 바로 둘레(한 칸 안)에 모인다', () => {
    const cards = Array.from({ length: 8 }, (_, i) => article(i * 1000, -i * 700));
    const c = center(clusterBox(cluster));
    for (const p of arrangeLayout(cluster, cards)) {
      expect(Math.abs(p.x - c.x)).toBeLessThan(400);
      expect(Math.abs(p.y - c.y)).toBeLessThan(400);
    }
  });

  it('다른 카드가 있는 칸은 건너뛴다', () => {
    const cards = [article(), article(), article()];
    const obstacle = cardBox(article(380, 110));
    const b = boxes(cards, arrangeLayout(cluster, cards, [obstacle]));
    for (const box of b) expect(hit(box, obstacle)).toBe(false);
  });

  it('원래 이슈 카드 오른쪽에 있던 카드는 오른쪽, 왼쪽에 있던 카드는 왼쪽에 놓는다', () => {
    const cards = [article(2000, 100), article(-2000, 100)];
    const [right, left] = arrangeLayout(cluster, cards);
    expect(right!.x).toBeGreaterThan(0);
    expect(left!.x).toBeLessThan(0);
  });
});
