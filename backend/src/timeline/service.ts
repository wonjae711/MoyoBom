import type { BoardService } from '../boards/service.js';
import { BoardError, type BoardItem, type BoardSnapshot } from '../boards/types.js';

/**
 * F-14 이슈 타임라인 (2026-11-28 구현).
 * 보드의 기사 카드를 발행 시각 순서로 보여 준다. AI 없이 발행순으로만 만들고, 결과는 저장하지 않고 볼 때마다 계산한다
 * (2026-11-28 사용자 결정). 보드를 읽기만 하므로 카드 배치는 바뀌지 않는다.
 * LangGraph로 만들었다가 2026-11-28 사용자 결정으로 쓰지 않기로 해 일반 함수로 바꿨다.
 *
 * 날짜 정책 (requirements.md F-14): 기사 발행 시각(published_at) 기준, 한국 시간으로 날짜를 나눈다. 같은 시각은 기사 id 순.
 * 발행일이 없는 기사(링크로 추가했는데 페이지에 날짜가 없던 경우)는 "발행일 미상"으로 따로 두고 수집 시각으로 대신하지 않는다.
 * 같은 기사가 보드에 두 번 있으면 한 줄로 합치고 카드 id를 모두 담는다.
 * 메모는 연결선(F-10)으로 기사 카드에 이어진 것만 그 기사 아래에 붙인다.
 */

export type TimelineScope = { kind: 'board' } | { kind: 'items'; itemIds: string[] } | { kind: 'cluster'; clusterId: string };

export interface TimelineMemo {
  itemId: string;
  content: string;
}

export interface TimelineEntry {
  articleId: string;
  /** 이 기사의 보드 카드들 (같은 기사를 두 번 올렸으면 여러 개) */
  itemIds: string[];
  title: string;
  source: string;
  originalLink: string;
  publishedAt: string | null;
  /** 한국 시간 날짜 YYYY-MM-DD (발행일 미상이면 null) */
  day: string | null;
  memos: TimelineMemo[];
}

export interface Timeline {
  scope: TimelineScope['kind'];
  /** 계산할 때의 보드 변경 순번 */
  seq: number;
  /** 발행 시각 순서 */
  entries: TimelineEntry[];
  /** 발행일 미상 (카드 id 순) */
  undated: TimelineEntry[];
  /** 고른 카드 중 타임라인에 넣지 않은 것: 기사가 아닌 카드(연결된 메모 제외)·이미 삭제된 카드 */
  skipped: { notArticle: number; missing: number };
}

const KST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
/** 한국 시간 날짜 (en-CA 형식이 YYYY-MM-DD) */
export function kstDay(iso: string): string {
  return KST_DAY.format(new Date(iso));
}

const byNumericId = (a: string, b: string) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);

/**
 * 타임라인 계산 (읽기 전용 — 결과를 저장하지 않는다).
 * 보드를 한 시점으로 읽고(멤버가 아니면 not_found) → 범위 고르기 → 날짜 정리·정렬 → 메모 붙이기 → 검증
 */
export async function buildTimeline(
  boards: Pick<BoardService, 'getSnapshot'>,
  input: { boardId: string; userId: string; scope: TimelineScope },
): Promise<Timeline> {
  const snapshot = await boards.getSnapshot(input.boardId, input.userId);
  const links = memoLinks(snapshot);
  const { articles, skipped } = pick(snapshot, input.scope, links.byArticleCard);
  const { entries, undated } = normalize(articles);
  const attach = (entry: TimelineEntry): TimelineEntry => {
    const memos = new Map<string, TimelineMemo>();
    for (const itemId of entry.itemIds) for (const memo of links.byArticleCard.get(itemId) ?? []) memos.set(memo.itemId, memo);
    return { ...entry, memos: [...memos.values()].sort((a, b) => byNumericId(a.itemId, b.itemId)) };
  };
  const timeline: Timeline = {
    scope: input.scope.kind,
    seq: snapshot.board.seq,
    entries: entries.map(attach),
    undated: undated.map(attach),
    skipped,
  };
  validate(snapshot, timeline);
  return timeline;
}

/** 범위 고르기: 보드 전체 / 고른 카드 / AI 이슈 묶음 */
function pick(snapshot: BoardSnapshot, scope: TimelineScope, memosByArticleCard: Map<string, TimelineMemo[]>) {
  const byId = new Map(snapshot.items.map((item) => [item.id, item]));
  let ids: string[];
  if (scope.kind === 'board') ids = snapshot.items.map((item) => item.id);
  else if (scope.kind === 'items') ids = [...new Set(scope.itemIds)];
  else {
    const cluster = snapshot.clusters.find((c) => c.id === scope.clusterId);
    if (!cluster) throw new BoardError('not_found', '이슈 묶음을 찾을 수 없어요. AI 정리를 다시 확인해 주세요');
    ids = cluster.itemIds;
  }
  const present = ids.map((id) => byId.get(id)).filter((item): item is BoardItem => Boolean(item));
  const articles = present.filter((item) => item.type === 'article' && item.articleId && item.article);
  // 이번 범위의 기사에 연결선으로 이어진 메모는 그 기사 아래에 붙으므로 "빠진 카드"로 세지 않는다.
  // 범위 밖 기사에만 이어진 메모는 표시되지 않으니 빠진 카드로 센다 (Codex F-REV-03)
  const shownMemos = new Set(articles.flatMap((item) => (memosByArticleCard.get(item.id) ?? []).map((memo) => memo.itemId)));
  const notArticle = present.filter((item) => !articles.includes(item) && !shownMemos.has(item.id)).length;
  return { articles, skipped: { notArticle, missing: ids.length - present.length } };
}

/** 같은 기사 합치기 → 한국 시간 날짜 → 발행 시각 순서 (같은 시각은 기사 id 순), 발행일 미상은 따로 */
function normalize(articles: BoardItem[]) {
  const merged = new Map<string, TimelineEntry>();
  for (const item of articles) {
    const article = item.article!;
    const existing = merged.get(item.articleId!);
    if (existing) {
      existing.itemIds.push(item.id);
      continue;
    }
    merged.set(item.articleId!, {
      articleId: item.articleId!,
      itemIds: [item.id],
      title: article.title,
      source: article.source,
      originalLink: article.originalLink,
      publishedAt: article.publishedAt,
      day: article.publishedAt ? kstDay(article.publishedAt) : null,
      memos: [],
    });
  }
  const all = [...merged.values()];
  for (const entry of all) entry.itemIds.sort(byNumericId);
  const entries = all
    .filter((e) => e.publishedAt)
    .sort((a, b) => Date.parse(a.publishedAt!) - Date.parse(b.publishedAt!) || byNumericId(a.articleId, b.articleId));
  const undated = all.filter((e) => !e.publishedAt).sort((a, b) => byNumericId(a.itemIds[0]!, b.itemIds[0]!));
  return { entries, undated };
}

/** 검증: 모든 줄이 이 보드의 기사 카드를 가리키고, 순서·중복 규칙을 지키는지 (어기면 결과를 내보내지 않는다) */
function validate(snapshot: BoardSnapshot, timeline: Timeline): void {
  const items = new Map(snapshot.items.map((item) => [item.id, item]));
  const seen = new Set<string>();
  for (const entry of [...timeline.entries, ...timeline.undated]) {
    if (seen.has(entry.articleId)) throw new Error(`타임라인 검증 실패: 기사 ${entry.articleId} 중복`);
    seen.add(entry.articleId);
    for (const id of entry.itemIds) {
      const item = items.get(id);
      if (item?.type !== 'article' || item.articleId !== entry.articleId) throw new Error(`타임라인 검증 실패: 카드 ${id}`);
    }
    for (const memo of entry.memos) if (items.get(memo.itemId)?.type !== 'memo') throw new Error(`타임라인 검증 실패: 메모 ${memo.itemId}`);
  }
  for (let i = 1; i < timeline.entries.length; i++) {
    if (Date.parse(timeline.entries[i - 1]!.publishedAt!) > Date.parse(timeline.entries[i]!.publishedAt!)) {
      throw new Error('타임라인 검증 실패: 순서');
    }
  }
}

/** 메모 카드 → 연결선으로 이어진 기사 카드 (양방향 연결선이라 어느 쪽이든) */
function memoLinks(snapshot: BoardSnapshot) {
  const items = new Map(snapshot.items.map((item) => [item.id, item]));
  const byArticleCard = new Map<string, TimelineMemo[]>();
  for (const { fromId, toId } of snapshot.connections) {
    const a = items.get(fromId);
    const b = items.get(toId);
    if (!a || !b) continue;
    const [article, memo] = a.type === 'article' && b.type === 'memo' ? [a, b] : b.type === 'article' && a.type === 'memo' ? [b, a] : [];
    if (!article || !memo) continue;
    const list = byArticleCard.get(article.id) ?? [];
    list.push({ itemId: memo.id, content: memo.content ?? '' });
    byArticleCard.set(article.id, list);
  }
  return { byArticleCard };
}
