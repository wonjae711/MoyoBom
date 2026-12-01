/**
 * AI 이슈 "자동 정렬" 배치 계산 (F-08 처리 로직 6).
 * 서버는 카드의 실제 높이를 모르므로 화면(frontend/src/board/cardLayout.ts)과 같은 너비·추정 높이를 쓴다.
 * 카드 (x, y)는 카드 가운데, 클러스터 카드 (x, y)는 가로 가운데·위쪽 끝이다 (화면 좌표 규칙과 같음)
 */
export interface LayoutCard {
  type: 'article' | 'memo' | 'photo';
  scale: number;
  hasImage: boolean;
}
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const CARD_WIDTH = { article: 280, memo: 240, photo: 240 } as const;
const CLUSTER_WIDTH = 280;
/** 요약 4줄 + 버튼 기준 (화면 실측 약 210) */
const CLUSTER_HEIGHT = 220;
/** 기사 사진 높이 148 (화면 .card__image) */
const IMAGE_HEIGHT = 148;
const GAP = 48;
/** 둘레 칸을 찾는 범위 (클러스터 카드에서 몇 칸까지) */
const MAX_RING = 8;

export function cardSize(card: LayoutCard): { w: number; h: number } {
  const base = card.type === 'article' ? 170 + (card.hasImage ? IMAGE_HEIGHT : 0) : card.type === 'memo' ? 150 : 300;
  return { w: CARD_WIDTH[card.type] * card.scale, h: base * card.scale };
}

export function cardBox(card: LayoutCard & { x: number; y: number }): Box {
  const { w, h } = cardSize(card);
  return { x0: card.x - w / 2, y0: card.y - h / 2, x1: card.x + w / 2, y1: card.y + h / 2 };
}

export function clusterBox(cluster: { x: number; y: number }): Box {
  return { x0: cluster.x - CLUSTER_WIDTH / 2, y0: cluster.y, x1: cluster.x + CLUSTER_WIDTH / 2, y1: cluster.y + CLUSTER_HEIGHT };
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 + GAP / 2 && b.x0 < a.x1 + GAP / 2 && a.y0 < b.y1 + GAP / 2 && b.y0 < a.y1 + GAP / 2;

/**
 * 클러스터 카드를 가운데 두고 그 둘레 칸에 카드를 모은다 (2026-12-01 사용자 요청 — 이슈 카드 주위로 모이게).
 * - 칸 크기는 가장 큰 카드(또는 클러스터 카드) + 간격이라 카드끼리 겹치지 않는다
 * - 가까운 칸부터 쓰고, 다른 카드·클러스터 카드(obstacles)와 겹치는 칸은 건너뛴다
 * - 카드가 원래 클러스터 카드의 어느 쪽에 있었는지(각도) 순서를 지켜 칸에 넣는다 — 원래 가까이 있던 카드는 정렬 뒤에도 가까이
 */
export function arrangeLayout(
  cluster: { x: number; y: number },
  cards: (LayoutCard & { x: number; y: number })[],
  obstacles: Box[] = [],
): { x: number; y: number }[] {
  if (cards.length === 0) return [];
  const sizes = cards.map(cardSize);
  const cellW = Math.max(CLUSTER_WIDTH, ...sizes.map((s) => s.w)) + GAP;
  const cellH = Math.max(CLUSTER_HEIGHT, ...sizes.map((s) => s.h)) + GAP;
  const cx = cluster.x;
  const cy = cluster.y + CLUSTER_HEIGHT / 2;
  const half = { w: (cellW - GAP) / 2, h: (cellH - GAP) / 2 };

  // 둘레 칸 후보: 가까운 순 (같은 거리면 오른쪽부터 시계 방향)
  const slots: { x: number; y: number; d: number; a: number }[] = [];
  for (let i = -MAX_RING; i <= MAX_RING; i++)
    for (let j = -MAX_RING; j <= MAX_RING; j++) {
      if (i === 0 && j === 0) continue;
      const x = cx + i * cellW;
      const y = cy + j * cellH;
      slots.push({ x, y, d: Math.hypot(i * cellW, j * cellH), a: angle(x - cx, y - cy) });
    }
  slots.sort((p, q) => p.d - q.d || p.a - q.a);
  const free = (p: { x: number; y: number }) =>
    !obstacles.some((o) => overlaps({ x0: p.x - half.w, y0: p.y - half.h, x1: p.x + half.w, y1: p.y + half.h }, o));
  const chosen = slots.filter(free).slice(0, cards.length);
  // 빈 칸이 모자라면(보드가 꽉 찬 경우) 겹치더라도 가까운 칸을 쓴다
  for (const slot of slots) {
    if (chosen.length >= cards.length) break;
    if (!chosen.includes(slot)) chosen.push(slot);
  }

  // 원래 방향과 가장 가까운 칸부터 짝짓는다 (각도 차이가 작은 짝을 먼저 — 0°/360° 경계도 이어서 계산)
  const pairs: { i: number; k: number; cost: number }[] = [];
  cards.forEach((c, i) => {
    const a = angle(c.x - cx, c.y - cy);
    chosen.forEach((slot, k) => {
      const diff = Math.abs(a - slot.a);
      pairs.push({ i, k, cost: Math.min(diff, 2 * Math.PI - diff) });
    });
  });
  pairs.sort((p, q) => p.cost - q.cost || p.k - q.k || p.i - q.i);
  const out: { x: number; y: number }[] = new Array(cards.length);
  const usedSlot = new Set<number>();
  for (const { i, k } of pairs) {
    if (out[i] || usedSlot.has(k)) continue;
    usedSlot.add(k);
    out[i] = { x: Math.round(chosen[k]!.x), y: Math.round(chosen[k]!.y) };
  }
  return out;
}

/** 오른쪽 0에서 시계 방향 0~2π (화면은 y가 아래로 커짐) */
function angle(dx: number, dy: number): number {
  const a = Math.atan2(dy, dx);
  return a < 0 ? a + 2 * Math.PI : a;
}
