import { describe, expect, it } from 'vitest';
import { arrangeLayout, cardBox, clusterBox, type Box, type LayoutCard } from './arrangeLayout.js';

const article = (hasImage = true, scale = 1): LayoutCard => ({ type: 'article', scale, hasImage });
const boxes = (cards: LayoutCard[], pos: { x: number; y: number }[]) => cards.map((c, i) => cardBox({ ...c, ...pos[i]! }));
const hit = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

describe('[F-08] 자동 정렬 배치', () => {
  it('사진 있는 기사·큰 카드도 서로 겹치지 않는다', () => {
    const cards = [article(), article(false), article(true, 1.5), { type: 'photo', scale: 1, hasImage: false } as LayoutCard, article(), { type: 'memo', scale: 2, hasImage: false } as LayoutCard, article()];
    const b = boxes(cards, arrangeLayout({ x: 0, y: 0 }, cards));
    for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) expect(hit(b[i]!, b[j]!)).toBe(false);
  });

  it('클러스터 카드 오른쪽에 놓고 클러스터 카드와 겹치지 않는다', () => {
    const cards = [article(), article()];
    const cluster = { x: 100, y: 50 };
    const b = boxes(cards, arrangeLayout(cluster, cards));
    for (const box of b) expect(hit(box, clusterBox(cluster))).toBe(false);
    expect(Math.min(...b.map((x) => x.y0))).toBe(50);
  });

  it('다른 카드가 있는 자리는 피해서 아래로 내린다', () => {
    const cards = [article(), article(), article()];
    const obstacle = cardBox({ ...article(), x: 500, y: 200 });
    const b = boxes(cards, arrangeLayout({ x: 0, y: 0 }, cards, [obstacle]));
    for (const box of b) expect(hit(box, obstacle)).toBe(false);
  });

  it('카드 수에 따라 2~4열', () => {
    const cols = (n: number) => new Set(arrangeLayout({ x: 0, y: 0 }, Array.from({ length: n }, () => article())).map((p) => p.x)).size;
    expect(cols(3)).toBe(2);
    expect(cols(6)).toBe(3);
    expect(cols(12)).toBe(4);
  });
});
