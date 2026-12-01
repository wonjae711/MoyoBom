import { Router, type Response } from 'express';
import { z } from 'zod';
import type { BoardService } from '../boards/service.js';
import { BoardError, type BoardErrorCode } from '../boards/types.js';
import { LinkError, type LinkErrorCode } from '../links/safeFetch.js';
import { QuotaError, UnreadableError, type LinkService } from '../links/service.js';
import { SummaryError } from '../ai/summarizer.js';
import { EmbeddingError } from '../ai/embedder.js';
import { ClusterBusyError, type ClusterService } from '../clusters/service.js';
import { AnswerError } from '../ai/answerer.js';
import type { QaService } from '../qa/service.js';
import { PhotoError, VIEW_EXPIRES_SECONDS, type PhotoErrorCode, type PhotoService } from '../photos/service.js';
import type { BoardNotifier } from '../realtime/boardSync.js';
import { MAX_GROUP_ITEMS } from '../boards/service.js';
import { buildTimeline, type TimelineScope } from '../timeline/service.js';

const titleSchema = z.object({ title: z.string().trim().min(1, '보드 이름을 입력해 주세요.').max(40, '보드 이름은 40자 이내로 입력해 주세요.') });
const isId = (value: string) => /^\d+$/.test(value);

const STATUS: Record<BoardErrorCode, number> = { not_found: 404, forbidden: 403, invalid: 400, invite_invalid: 404, locked: 409 };

export interface BoardRouteDeps {
  boards: BoardService;
  notifier: BoardNotifier;
  /** 링크 요약(F-03). 없으면 해당 API는 503 */
  links?: LinkService;
  /** AI 클러스터링(F-08). 없으면 해당 API는 503 */
  clusters?: ClusterService;
  /** 보드 질의응답(F-12). 없으면 해당 API는 503 */
  qa?: QaService;
  /** 사진 카드(F-05, S3). 없으면(버킷 미설정) 해당 API는 503 */
  photos?: PhotoService;
}

const coord = z.number().finite().min(-1_000_000).max(1_000_000);
const askSchema = z.object({ question: z.string().trim().min(2, '질문을 2자 이상 입력해 주세요').max(300, '질문은 300자 이내로 입력해 주세요') });
const clusterPlaceSchema = z.object({ x: coord, y: coord });
const linkSchema = z.object({ url: z.string().trim().min(1).max(2000), x: coord.default(0), y: coord.default(0) });

const photoUploadSchema = z.object({ contentType: z.string().max(100), size: z.number().int().positive() });
const PHOTO_STATUS: Record<PhotoErrorCode, number> = { invalid_type: 400, too_large: 413, not_uploaded: 400 };

const LINK_STATUS: Record<LinkErrorCode, number> = {
  invalid_url: 400,
  blocked: 400,
  not_html: 422,
  too_large: 422,
  too_many_redirects: 422,
  fetch_failed: 502,
  timeout: 504,
};

/** BoardError는 정해진 상태 코드로, 그 밖의 에러는 공통 에러 처리(500)로 넘긴다 */
function sendError(res: Response, error: unknown): void {
  if (!(error instanceof BoardError)) throw error;
  res.status(STATUS[error.code]).json({ error: error.message, code: error.code });
}

/** 링크 요약 관련 오류를 정해진 문구로 (내부 주소·원본 에러는 응답에 넣지 않음) */
function sendLinkError(res: Response, error: unknown): void {
  if (error instanceof LinkError) return void res.status(LINK_STATUS[error.code]).json({ error: error.message, code: error.code });
  if (error instanceof QuotaError) return void res.status(429).json({ error: error.message, code: 'quota', scope: error.scope });
  if (error instanceof UnreadableError) return void res.status(422).json({ error: error.message, code: 'unreadable' });
  if (error instanceof SummaryError) {
    console.error('[links] 요약 실패:', error.message);
    return void res.status(502).json({ error: 'AI 요약에 실패했습니다. 잠시 후 다시 시도해 주세요', code: 'summary_failed' });
  }
  sendError(res, error);
}

function badTitle(res: Response, error: z.ZodError): void {
  res.status(400).json({ error: error.issues[0]?.message ?? '입력값을 확인해 주세요', fields: ['title'] });
}

/** /api/boards — 보드 목록·생성·조회·수정·삭제(F-05·F-06), 초대 링크·멤버 관리(F-07). 모두 로그인 필요 */
export function createBoardsRouter({ boards, notifier, links, clusters, qa, photos }: BoardRouteDeps): Router {
  const router = Router();

  router.param('boardId', (_req, res, next, value: string) => {
    if (isId(value)) next();
    else res.status(404).json({ error: '보드를 찾을 수 없습니다', code: 'not_found' });
  });
  router.param('clusterId', (_req, res, next, value: string) => {
    if (isId(value)) next();
    else res.status(404).json({ error: '이미 사라진 클러스터입니다', code: 'not_found' });
  });

  router.get('/', async (_req, res) => {
    res.json({ boards: await boards.listBoards(res.locals.userId!) });
  });

  router.post('/', async (req, res) => {
    const parsed = titleSchema.safeParse(req.body);
    if (!parsed.success) return badTitle(res, parsed.error);
    res.status(201).json({ board: await boards.createBoard(res.locals.userId!, parsed.data.title) });
  });

  // 이슈 타임라인 (F-14): ?items=1,2,3 (고른 카드) 또는 ?cluster=5 (AI 이슈 묶음), 없으면 보드 전체. 읽기만 하고 저장하지 않는다
  router.get('/:boardId/timeline', async (req, res) => {
    const items = typeof req.query.items === 'string' ? req.query.items.split(',').filter(Boolean) : null;
    const cluster = typeof req.query.cluster === 'string' ? req.query.cluster : null;
    if ((items && (items.length === 0 || items.length > MAX_GROUP_ITEMS || !items.every(isId))) || (cluster !== null && !isId(cluster)) || (items && cluster)) {
      return void res.status(400).json({ error: '타임라인 범위가 올바르지 않습니다', code: 'invalid' });
    }
    const scope: TimelineScope = items ? { kind: 'items', itemIds: items } : cluster ? { kind: 'cluster', clusterId: cluster } : { kind: 'board' };
    try {
      res.json(await buildTimeline(boards, { boardId: req.params.boardId, userId: res.locals.userId!, scope }));
    } catch (error) {
      sendError(res, error);
    }
  });

  router.get('/:boardId', async (req, res) => {
    try {
      res.json(await boards.getSnapshot(req.params.boardId, res.locals.userId!));
    } catch (error) {
      sendError(res, error);
    }
  });

  router.patch('/:boardId', async (req, res) => {
    const parsed = titleSchema.safeParse(req.body);
    if (!parsed.success) return badTitle(res, parsed.error);
    try {
      await boards.renameBoard(req.params.boardId, res.locals.userId!, parsed.data.title);
      notifier.boardRenamed(req.params.boardId, parsed.data.title);
      res.status(204).end();
    } catch (error) {
      sendError(res, error);
    }
  });

  router.delete('/:boardId', async (req, res) => {
    try {
      await boards.deleteBoard(req.params.boardId, res.locals.userId!);
      await notifier.boardDeleted(req.params.boardId);
      void photos?.removeBoard(req.params.boardId);
      res.status(204).end();
    } catch (error) {
      sendError(res, error);
    }
  });

  /** 사진 업로드 허가증 (F-05): 브라우저가 이 url·fields로 S3에 바로 올린 뒤 key로 card:add(photo)를 보낸다 */
  router.post('/:boardId/photos', async (req, res) => {
    if (!photos) return void res.status(503).json({ error: '사진 카드를 사용할 수 없습니다', code: 'photos_disabled' });
    const parsed = photoUploadSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: '요청 형식이 올바르지 않습니다', code: 'invalid' });
    try {
      res.json(await photos.createUpload(req.params.boardId, res.locals.userId!, parsed.data));
    } catch (error) {
      if (error instanceof PhotoError) return void res.status(PHOTO_STATUS[error.code]).json({ error: error.message, code: error.code });
      sendError(res, error);
    }
  });

  /** 사진 보기: 멤버 확인 후 잠깐 쓰는 S3 주소로 넘긴다 (<img src>로 바로 씀) */
  router.get('/:boardId/items/:itemId/photo', async (req, res) => {
    if (!photos) return void res.status(503).json({ error: '사진 카드를 사용할 수 없습니다', code: 'photos_disabled' });
    if (!isId(req.params.itemId)) return void res.status(404).json({ error: '사진을 찾을 수 없습니다', code: 'not_found' });
    try {
      const url = await photos.viewUrl(req.params.boardId, res.locals.userId!, req.params.itemId);
      // 주소가 살아 있는 동안은 브라우저가 이 넘김을 다시 써도 된다 (본인 브라우저에만)
      res.set('Cache-Control', `private, max-age=${VIEW_EXPIRES_SECONDS - 60}`);
      res.redirect(302, url);
    } catch (error) {
      sendError(res, error);
    }
  });

  /** 오늘 남은 링크 요약 횟수 (F-03) */
  router.get('/:boardId/links/quota', async (_req, res) => {
    if (!links) return void res.status(503).json({ error: '링크 요약을 사용할 수 없습니다' });
    res.json({ remaining: await links.remaining(res.locals.userId!) });
  });

  /**
   * 링크로 기사 카드 추가 (F-03): 페이지를 가져와 AI로 요약하고 보드에 카드로 올린다.
   * 실패 이유는 정해진 문구로만 알린다 (내부 주소·원본 에러는 응답에 넣지 않음)
   */
  router.post('/:boardId/links', async (req, res) => {
    if (!links) return void res.status(503).json({ error: '링크 요약을 사용할 수 없습니다' });
    const parsed = linkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '기사 주소를 입력해 주세요', fields: parsed.error.issues.map((i) => i.path.join('.')) });
      return;
    }
    try {
      const result = await links.addLink({
        boardId: req.params.boardId,
        userId: res.locals.userId!,
        ip: req.ip ?? 'unknown',
        ...parsed.data,
      });
      notifier.cardAdded(req.params.boardId, result.item, res.locals.userId!);
      res.status(201).json(result);
    } catch (error) {
      sendLinkError(res, error);
    }
  });

  /** 링크 요약 미리보기 (B12): 가져오기·요약까지만 하고 카드는 만들지 않는다 */
  router.post('/:boardId/links/preview', async (req, res) => {
    if (!links) return void res.status(503).json({ error: '링크 요약을 사용할 수 없습니다' });
    const parsed = linkSchema.pick({ url: true }).safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: '기사 주소를 입력해 주세요', fields: ['url'] });
    try {
      res.json(await links.previewLink({ boardId: req.params.boardId, userId: res.locals.userId!, ip: req.ip ?? 'unknown', url: parsed.data.url }));
    } catch (error) {
      sendLinkError(res, error);
    }
  });

  /** 미리보기 확인 후 "보드에 추가" */
  router.post('/:boardId/links/confirm', async (req, res) => {
    if (!links) return void res.status(503).json({ error: '링크 요약을 사용할 수 없습니다' });
    const parsed = linkSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: '기사 주소를 입력해 주세요', fields: ['url'] });
    try {
      const item = await links.confirmLink({ boardId: req.params.boardId, userId: res.locals.userId!, ...parsed.data });
      notifier.cardAdded(req.params.boardId, item, res.locals.userId!);
      res.status(201).json({ item });
    } catch (error) {
      sendLinkError(res, error);
    }
  });

  /** 뉴스 화면에서 보드를 골라 기사 추가 (B7): 그 보드의 맨 아래 왼쪽에 놓는다 */
  router.post('/:boardId/articles', async (req, res) => {
    const parsed = z.object({ articleId: z.string().regex(/^\d+$/) }).safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: '기사를 골라 주세요', fields: ['articleId'] });
    try {
      const item = await boards.addArticleBelow(req.params.boardId, res.locals.userId!, parsed.data.articleId);
      notifier.cardAdded(req.params.boardId, item, res.locals.userId!);
      res.status(201).json({ item });
    } catch (error) {
      sendError(res, error);
    }
  });

  // ---------- AI 클러스터링 (F-08) — 보드 멤버 누구나 (C-05 기본안) ----------

  router.get('/:boardId/clusters/quota', async (_req, res) => {
    if (!clusters) return void res.status(503).json({ error: 'AI 분석을 사용할 수 없습니다' });
    res.json({ remaining: await clusters.remaining(res.locals.userId!) });
  });

  /** 보드의 기사 카드를 분석해 이슈별로 묶고 요약한다. 기존 클러스터는 새 결과로 바뀐다 */
  router.post('/:boardId/clusters', async (req, res) => {
    if (!clusters) return void res.status(503).json({ error: 'AI 분석을 사용할 수 없습니다' });
    try {
      const result = await clusters.run(req.params.boardId, res.locals.userId!, req.ip ?? 'unknown');
      notifier.clustersChanged(req.params.boardId, result.seq, result.clusters);
      res.status(201).json(result);
    } catch (error) {
      if (error instanceof ClusterBusyError) return void res.status(409).json({ error: error.message, code: 'busy' });
      if (error instanceof QuotaError) return void res.status(429).json({ error: error.message, code: 'quota', scope: error.scope });
      if (error instanceof EmbeddingError) {
        console.error('[clusters] 임베딩 실패:', error.message);
        return void res.status(502).json({ error: 'AI 분석에 실패했습니다. 잠시 후 다시 시도해 주세요', code: 'ai_failed' });
      }
      sendError(res, error);
    }
  });

  // ---------- 보드 질의응답 (F-12) — 보드 멤버 누구나, 답변은 묻는 사람에게만 ----------

  router.get('/:boardId/ask/quota', async (_req, res) => {
    if (!qa) return void res.status(503).json({ error: '질의응답을 사용할 수 없습니다' });
    res.json({ remaining: await qa.remaining(res.locals.userId!) });
  });

  /** 보드에 모은 기사만 근거로 질문에 답하고 출처(보드 카드)를 함께 돌려준다 */
  router.post('/:boardId/ask', async (req, res) => {
    if (!qa) return void res.status(503).json({ error: '질의응답을 사용할 수 없습니다' });
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? '질문을 입력해 주세요', fields: ['question'] });
      return;
    }
    try {
      res.json(await qa.ask(req.params.boardId, res.locals.userId!, req.ip ?? 'unknown', parsed.data.question));
    } catch (error) {
      if (error instanceof QuotaError) return void res.status(429).json({ error: error.message, code: 'quota', scope: error.scope });
      if (error instanceof EmbeddingError || error instanceof AnswerError) {
        console.error('[qa] AI 호출 실패:', error.message);
        return void res.status(502).json({ error: 'AI 답변에 실패했습니다. 잠시 후 다시 시도해 주세요', code: 'ai_failed' });
      }
      sendError(res, error);
    }
  });

  /** "제안 무시": 클러스터만 지운다 */
  router.delete('/:boardId/clusters/:clusterId', async (req, res) => {
    try {
      const result = await boards.dismissCluster(req.params.boardId, res.locals.userId!, req.params.clusterId);
      notifier.clustersChanged(req.params.boardId, result.seq, result.clusters);
      res.status(204).end();
    } catch (error) {
      sendError(res, error);
    }
  });

  /** AI 이슈 카드 옮기기 — 새 클러스터 목록을 돌려주고 접속 중인 모두에게 알린다 */
  router.patch('/:boardId/clusters/:clusterId', async (req, res) => {
    const parsed = clusterPlaceSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: '좌표가 올바르지 않습니다', code: 'invalid' });
    try {
      const result = await boards.placeCluster(req.params.boardId, res.locals.userId!, req.params.clusterId, parsed.data.x, parsed.data.y);
      notifier.clustersChanged(req.params.boardId, result.seq, result.clusters);
      res.json(result);
    } catch (error) {
      sendError(res, error);
    }
  });

  /** "자동 정렬" / "원래대로" — 옮겨진 카드를 돌려주고 접속 중인 모두에게 알린다 */
  for (const [action, run] of [
    ['arrange', (b: string, u: string, c: string) => boards.arrangeCluster(b, u, c)],
    ['restore', (b: string, u: string, c: string) => boards.restoreCluster(b, u, c)],
  ] as const) {
    router.post(`/:boardId/clusters/:clusterId/${action}`, async (req, res) => {
      try {
        const items = await run(req.params.boardId, res.locals.userId!, req.params.clusterId);
        notifier.cardsMoved(req.params.boardId, items, res.locals.userId!);
        res.json({ items });
      } catch (error) {
        sendError(res, error);
      }
    });
  }

  /** owner만: 현재 초대 링크 (없으면 새로 만듦) */
  router.get('/:boardId/invite', async (req, res) => {
    try {
      res.json(await boards.getInvite(req.params.boardId, res.locals.userId!));
    } catch (error) {
      sendError(res, error);
    }
  });

  /** owner만: 초대 링크 재발급 (기존 링크 무효화) */
  router.post('/:boardId/invite', async (req, res) => {
    try {
      res.status(201).json(await boards.reissueInvite(req.params.boardId, res.locals.userId!));
    } catch (error) {
      sendError(res, error);
    }
  });

  /** owner가 멤버를 내보내거나, editor가 스스로 나간다 */
  router.delete('/:boardId/members/:userId', async (req, res) => {
    if (!isId(req.params.userId)) {
      res.status(404).json({ error: '보드 멤버가 아닙니다', code: 'not_found' });
      return;
    }
    try {
      await boards.removeMember(req.params.boardId, res.locals.userId!, req.params.userId);
      await notifier.memberRemoved(req.params.boardId, req.params.userId);
      res.status(204).end();
    } catch (error) {
      sendError(res, error);
    }
  });

  return router;
}

/** /api/invites/:token — 초대 링크 열기·수락 (로그인 필요, 비로그인은 화면에서 로그인 후 복귀) */
export function createInvitesRouter({ boards, notifier }: BoardRouteDeps): Router {
  const router = Router();
  const tokenOk = (token: string) => /^[A-Za-z0-9_-]{16,64}$/.test(token);

  router.get('/:token', async (req, res) => {
    if (!tokenOk(req.params.token)) return sendError(res, new BoardError('invite_invalid', '올바르지 않은 초대 링크입니다'));
    try {
      res.json(await boards.previewInvite(req.params.token));
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post('/:token/accept', async (req, res) => {
    if (!tokenOk(req.params.token)) return sendError(res, new BoardError('invite_invalid', '올바르지 않은 초대 링크입니다'));
    try {
      const result = await boards.acceptInvite(req.params.token, res.locals.userId!);
      if (result.joined) notifier.membersChanged(result.boardId);
      res.json(result);
    } catch (error) {
      sendError(res, error);
    }
  });

  return router;
}
