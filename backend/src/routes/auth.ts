import { Router } from 'express';
import {
  REFRESH_COOKIE,
  clearAuthCookies,
  readCookie,
  requireAuth,
  setAuthCookies,
  type CookieSettings,
  type LiveSessions,
} from '../auth/http.js';
import type { AuthService } from '../auth/service.js';

export interface AuthRouteDeps {
  auth: Pick<AuthService, 'refresh' | 'logout' | 'getUser'>;
  jwtSecret: string;
  cookies: CookieSettings;
  /** 주면 보호된 API마다 세션이 살아 있는지 확인한다 (배포 서버). 테스트에서는 생략 가능 */
  liveSessions?: LiveSessions;
  /** 로그아웃으로 세션이 끝났을 때 — 그 세션의 열린 소켓을 바로 끊는다 */
  onSessionEnded?: (sessionId: string) => void;
}

/**
 * /api/auth — 토큰 갱신, 로그아웃, 내 정보 (F-07).
 * 로그인·가입은 카카오·네이버 소셜 로그인만 쓴다 (routes/oauth.ts). 이메일 가입·로그인은 2026-10-06 사용자 결정으로 제거
 */
export function createAuthRouter(deps: AuthRouteDeps): Router {
  const router = Router();

  // 본문 {activity: false}: 사용자 활동이 아닌 자동 갱신 — access만 새로 받고 3시간 만료 시각은 연장하지 않는다
  router.post('/refresh', async (req, res) => {
    const token = readCookie(req.headers.cookie, REFRESH_COOKIE);
    const extend = (req.body as { activity?: unknown } | undefined)?.activity !== false;
    const result = token ? await deps.auth.refresh(token, { extend }) : null;
    if (!result) {
      clearAuthCookies(res, deps.cookies);
      res.status(401).json({ error: '다시 로그인해 주세요' });
      return;
    }
    setAuthCookies(res, result.tokens, deps.cookies);
    res.json({ user: result.user });
  });

  router.post('/logout', async (req, res) => {
    const sessionId = await deps.auth.logout(readCookie(req.headers.cookie, REFRESH_COOKIE));
    if (sessionId) deps.onSessionEnded?.(sessionId);
    clearAuthCookies(res, deps.cookies);
    res.status(204).end();
  });

  router.get('/me', requireAuth(deps.jwtSecret, deps.liveSessions), async (_req, res) => {
    const user = await deps.auth.getUser(res.locals.userId!);
    if (!user) {
      clearAuthCookies(res, deps.cookies);
      res.status(401).json({ error: '다시 로그인해 주세요' });
      return;
    }
    res.json({ user });
  });

  return router;
}
