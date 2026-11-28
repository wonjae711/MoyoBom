import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { BoardService } from '../boards/service.js';
import { BoardError, type BoardItem, type BoardSnapshot } from '../boards/types.js';

/**
 * F-14 이슈 타임라인 (2026-11-28, 사용자 선택 — LangGraph로 구현).
 * 보드의 기사 카드를 발행 시각 순서로 보여 준다. 이번 범위는 AI 없이 발행순으로만 만들고(사용자 결정: 결과는 저장하지 않고
 * 볼 때마다 계산), 그래프는 단계(권한 확인 → 보드 읽기 → 범위 고르기 → 날짜 정리·정렬 → 메모 붙이기 → 검증)를 나눠
 * 나중에 AI 사건 설명 단계를 끼워 넣을 자리를 만든다. 보드를 읽기만 하므로 카드 배치는 바뀌지 않는다.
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
  /** 계산할 때의 보드 변경 순번 — 화면은 보드가 바뀌면 다시 계산할지 판단한다 */
  seq: number;
  /** 발행 시각 순서 */
  entries: TimelineEntry[];
  /** 발행일 미상 (카드 id 순) */
  undated: TimelineEntry[];
  /** 고른 카드 중 타임라인에 넣지 않은 것: 기사가 아닌 카드(연결된 메모 제외)·이미 삭제된 카드 */
  skipped: { notArticle: number; missing: number };
}

const TimelineState = Annotation.Root({
  boardId: Annotation<string>(),
  userId: Annotation<string>(),
  scope: Annotation<TimelineScope>(),
  snapshot: Annotation<BoardSnapshot | null>(),
  /** 범위 안의 기사 카드 */
  articles: Annotation<BoardItem[]>(),
  skipped: Annotation<Timeline['skipped']>(),
  entries: Annotation<TimelineEntry[]>(),
  undated: Annotation<TimelineEntry[]>(),
});
type State = typeof TimelineState.State;

const KST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
/** 한국 시간 날짜 (en-CA 형식이 YYYY-MM-DD) */
export function kstDay(iso: string): string {
  return KST_DAY.format(new Date(iso));
}

const byNumericId = (a: string, b: string) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);

/** 그래프를 만든다. 서버가 뜰 때 한 번 만들어 요청마다 실행한다 */
export function buildTimelineGraph(boards: Pick<BoardService, 'getRole' | 'getSnapshot'>) {
  // 1. 보드 멤버인지 확인 (아니면 보드가 없는 것처럼 404)
  const authorize = async (state: State): Promise<Partial<State>> => {
    if (!(await boards.getRole(state.boardId, state.userId))) throw new BoardError('not_found', '보드를 찾을 수 없습니다');
    return {};
  };

  // 2. 보드를 한 시점으로 읽는다 (카드·연결선·클러스터가 같은 순번)
  const load = async (state: State): Promise<Partial<State>> => ({
    snapshot: await boards.getSnapshot(state.boardId, state.userId),
  });

  // 3. 범위 고르기: 보드 전체 / 고른 카드 / AI 이슈 묶음
  const pick = (state: State): Partial<State> => {
    const snapshot = state.snapshot!;
    const byId = new Map(snapshot.items.map((item) => [item.id, item]));
    let ids: string[];
    if (state.scope.kind === 'board') ids = snapshot.items.map((item) => item.id);
    else if (state.scope.kind === 'items') ids = [...new Set(state.scope.itemIds)];
    else {
      const { clusterId } = state.scope;
      const cluster = snapshot.clusters.find((c) => c.id === clusterId);
      if (!cluster) throw new BoardError('not_found', '이슈 묶음을 찾을 수 없어요. AI 정리를 다시 확인해 주세요');
      ids = cluster.itemIds;
    }
    const present = ids.map((id) => byId.get(id)).filter((item): item is BoardItem => Boolean(item));
    const articles = present.filter((item) => item.type === 'article' && item.articleId && item.article);
    // 연결선으로 기사에 이어진 메모는 다음 단계에서 붙이므로 "빠진 카드"로 세지 않는다
    const { linked } = memoLinks(snapshot);
    const notArticle = present.filter((item) => !articles.includes(item) && !(item.type === 'memo' && linked.has(item.id))).length;
    return { articles, skipped: { notArticle, missing: ids.length - present.length } };
  };

  // 4. 같은 기사 합치기 → 한국 시간 날짜 → 발행 시각 순서 (같은 시각은 기사 id 순), 발행일 미상은 따로
  const normalize = (state: State): Partial<State> => {
    const merged = new Map<string, TimelineEntry>();
    for (const item of state.articles) {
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
  };

  // 5. 연결선으로 이어진 메모를 기사 아래에 붙인다 (메모 id 순, 한 기사에 같은 메모는 한 번)
  const attachMemos = (state: State): Partial<State> => {
    const links = memoLinks(state.snapshot!);
    const attach = (entry: TimelineEntry): TimelineEntry => {
      const memos = new Map<string, TimelineMemo>();
      for (const itemId of entry.itemIds) for (const memo of links.byArticleCard.get(itemId) ?? []) memos.set(memo.itemId, memo);
      return { ...entry, memos: [...memos.values()].sort((a, b) => byNumericId(a.itemId, b.itemId)) };
    };
    return { entries: state.entries.map(attach), undated: state.undated.map(attach) };
  };

  // 6. 검증: 만든 줄이 모두 이 보드의 기사 카드를 가리키고, 순서·중복 규칙을 지키는지 (어기면 결과를 내보내지 않는다)
  const validate = (state: State): Partial<State> => {
    const items = new Map(state.snapshot!.items.map((item) => [item.id, item]));
    const seen = new Set<string>();
    for (const entry of [...state.entries, ...state.undated]) {
      if (seen.has(entry.articleId)) throw new Error(`타임라인 검증 실패: 기사 ${entry.articleId} 중복`);
      seen.add(entry.articleId);
      for (const id of entry.itemIds) {
        const item = items.get(id);
        if (item?.type !== 'article' || item.articleId !== entry.articleId) throw new Error(`타임라인 검증 실패: 카드 ${id}`);
      }
      for (const memo of entry.memos) if (items.get(memo.itemId)?.type !== 'memo') throw new Error(`타임라인 검증 실패: 메모 ${memo.itemId}`);
    }
    for (let i = 1; i < state.entries.length; i++) {
      if (Date.parse(state.entries[i - 1]!.publishedAt!) > Date.parse(state.entries[i]!.publishedAt!)) throw new Error('타임라인 검증 실패: 순서');
    }
    return {};
  };

  return new StateGraph(TimelineState)
    .addNode('authorize', authorize)
    .addNode('load', load)
    .addNode('pick', pick)
    .addNode('normalize', normalize)
    .addNode('attachMemos', attachMemos)
    .addNode('validate', validate)
    .addEdge(START, 'authorize')
    .addEdge('authorize', 'load')
    .addEdge('load', 'pick')
    .addEdge('pick', 'normalize')
    .addEdge('normalize', 'attachMemos')
    .addEdge('attachMemos', 'validate')
    .addEdge('validate', END)
    .compile();
}

/** 메모 카드 → 연결선으로 이어진 기사 카드 (양방향 연결선이라 어느 쪽이든) */
function memoLinks(snapshot: BoardSnapshot) {
  const items = new Map(snapshot.items.map((item) => [item.id, item]));
  const byArticleCard = new Map<string, TimelineMemo[]>();
  const linked = new Set<string>();
  for (const { fromId, toId } of snapshot.connections) {
    const a = items.get(fromId);
    const b = items.get(toId);
    if (!a || !b) continue;
    const [article, memo] = a.type === 'article' && b.type === 'memo' ? [a, b] : b.type === 'article' && a.type === 'memo' ? [b, a] : [];
    if (!article || !memo) continue;
    linked.add(memo.id);
    const list = byArticleCard.get(article.id) ?? [];
    list.push({ itemId: memo.id, content: memo.content ?? '' });
    byArticleCard.set(article.id, list);
  }
  return { linked, byArticleCard };
}

export type TimelineGraph = ReturnType<typeof buildTimelineGraph>;

/** 타임라인 계산 (읽기 전용 — 결과를 저장하지 않는다) */
export async function runTimeline(
  graph: TimelineGraph,
  input: { boardId: string; userId: string; scope: TimelineScope },
): Promise<Timeline> {
  const state = await graph.invoke({ ...input, snapshot: null, articles: [], entries: [], undated: [], skipped: { notArticle: 0, missing: 0 } });
  return {
    scope: input.scope.kind,
    seq: state.snapshot!.board.seq,
    entries: state.entries,
    undated: state.undated,
    skipped: state.skipped,
  };
}
