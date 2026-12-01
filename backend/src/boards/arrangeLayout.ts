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
const CLUSTER_HEIGHT = 170;
/** 기사 사진 높이 148 (화면 .card__image) */
const IMAGE_HEIGHT = 148;
const GAP = 48;
const STEP = 60;
const MAX_TRIES = 200;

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
 * 클러스터 카드 오른쪽에 카드 크기만큼 간격을 둔 격자로 놓는다.
 * 열 수는 카드 수에 따라 2~4열, 행 높이는 그 행에서 가장 큰 카드 기준.
 * 다른 카드·클러스터 카드(obstacles)와 겹치면 겹치지 않을 때까지 격자를 아래로 내린다
 */
export function arrangeLayout(cluster: { x: number; y: number }, cards: LayoutCard[], obstacles: Box[] = []): { x: number; y: number }[] {
  if (cards.length === 0) return [];
  const sizes = cards.map(cardSize);
  const cols = cards.length <= 4 ? 2 : cards.length <= 9 ? 3 : 4;
  const colWidth = Math.max(...sizes.map((s) => s.w));
  const rowHeights: number[] = [];
  sizes.forEach((s, i) => {
    const row = Math.floor(i / cols);
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, s.h);
  });
  const rowTops = rowHeights.map((_, r) => rowHeights.slice(0, r).reduce((sum, h) => sum + h + GAP, 0));
  const left = cluster.x + CLUSTER_WIDTH / 2 + GAP;
  const width = Math.min(cols, cards.length) * colWidth + (Math.min(cols, cards.length) - 1) * GAP;
  const height = rowTops[rowTops.length - 1]! + rowHeights[rowHeights.length - 1]!;

  let dy = 0;
  for (let i = 0; i < MAX_TRIES; i++) {
    const grid = { x0: left, y0: cluster.y + dy, x1: left + width, y1: cluster.y + dy + height };
    if (!obstacles.some((o) => overlaps(grid, o))) break;
    dy += STEP;
  }
  return sizes.map((_, i) => {
    const row = Math.floor(i / cols);
    const col = i % cols;
    return {
      x: Math.round(left + col * (colWidth + GAP) + colWidth / 2),
      y: Math.round(cluster.y + dy + rowTops[row]! + rowHeights[row]! / 2),
    };
  });
}
