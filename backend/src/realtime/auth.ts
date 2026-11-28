import type { Server } from 'socket.io';
import { ACCESS_COOKIE, readCookie, type LiveSessions } from '../auth/http.js';
import { verifyAccessSession } from '../auth/tokens.js';

export const UNAUTHORIZED = 'unauthorized';
/** 세션이 끝나 서버가 소켓을 끊기 직전에 보내는 이벤트 */
export const SESSION_EXPIRED_EVENT = 'session:expired';

/**
 * 소켓 연결 인증 (설계 원칙 5: WebSocket 연결도 JWT 인증 필수).
 * 같은 출처의 연결은 브라우저가 access_token 쿠키를 함께 보내므로 그것을 검증한다.
 * 다른 사이트에서 연결을 여는 공격(Cross-Site WebSocket Hijacking)을 막기 위해 Origin도 확인한다.
 * 세션 id(sid)가 없는 예전 토큰은 거절한다 — 클라이언트가 갱신해 sid가 있는 토큰으로 다시 연결한다.
 * liveSessions를 주면 끝난 세션(로그아웃·3시간 미사용)의 토큰도 거절한다.
 * 실패하면 클라이언트는 connect_error(message: 'unauthorized')를 받는다.
 */
export function attachSocketAuth(
  io: Server,
  options: { jwtSecret: string; appOrigin: string; liveSessions?: LiveSessions },
): void {
  io.use(async (socket, next) => {
    const { origin, cookie } = socket.handshake.headers;
    if (origin && origin !== options.appOrigin) {
      next(new Error(UNAUTHORIZED));
      return;
    }
    const token = readCookie(cookie, ACCESS_COOKIE);
    const session = token ? await verifyAccessSession(token, options.jwtSecret) : null;
    if (!session?.sessionId) {
      next(new Error(UNAUTHORIZED));
      return;
    }
    if (options.liveSessions) {
      let live: boolean;
      try {
        live = (await options.liveSessions([session.sessionId])).has(session.sessionId);
      } catch (error) {
        console.error('[realtime] 연결 세션 확인 실패', error);
        next(new Error('server_error'));
        return;
      }
      if (!live) {
        next(new Error(UNAUTHORIZED));
        return;
      }
    }
    socket.data.userId = session.userId;
    socket.data.sessionId = session.sessionId;
    next();
  });
}

function expire(socket: { emit: (event: string) => void; disconnect: (close: boolean) => void }): void {
  socket.emit(SESSION_EXPIRED_EVENT);
  socket.disconnect(true);
}

/** 로그아웃한 세션의 열린 소켓을 바로 끊는다 (주기 확인을 기다리지 않음) */
export function endSocketSession(io: Server, sessionId: string): void {
  for (const socket of io.of('/').sockets.values()) {
    if (socket.data.sessionId === sessionId) expire(socket);
  }
}

export interface SocketSessionCheckDeps {
  /** 주어진 세션 중 아직 살아 있는 것 (AuthService.liveSessions) */
  liveSessions: (sessionIds: string[]) => Promise<Set<string>>;
  intervalMs?: number;
}

/**
 * 열린 소켓의 세션 확인 (F-07, 2026-10-16 Codex b09d327 회신).
 * 소켓은 연결할 때만 토큰을 검사하므로, 3시간 미사용·로그아웃으로 세션(refresh token)이 끝나도 그대로 남는다.
 * 주기적으로(기본 1분) 세션이 살아 있는지 확인해 끝난 세션의 소켓에 session:expired를 보내고 끊는다.
 * 정상 상황에서 3시간 미사용 뒤 끊기기까지 최대 약 1분 늦을 수 있다 — 그 사이 REST 요청·새 연결은
 * requireAuth·attachSocketAuth가 서버 시각으로 따로 막는다. DB 오류로 확인하지 못하면 다음 확인까지 미룬다.
 */
export function startSocketSessionCheck(io: Server, deps: SocketSessionCheckDeps): { check: () => Promise<void>; stop: () => void } {
  const check = async () => {
    const sockets = [...io.of('/').sockets.values()];
    const ids = [...new Set(sockets.map((socket) => String(socket.data.sessionId)))];
    if (ids.length === 0) return;
    let live: Set<string>;
    try {
      live = await deps.liveSessions(ids);
    } catch (error) {
      // DB 오류로 확인하지 못하면 끊지 않는다 (다음 확인에서 다시)
      console.error('[realtime] 소켓 세션 확인 실패', error);
      return;
    }
    for (const socket of sockets) {
      if (!live.has(String(socket.data.sessionId))) expire(socket);
    }
  };
  const timer = setInterval(() => void check(), deps.intervalMs ?? 60_000);
  timer.unref();
  return { check, stop: () => clearInterval(timer) };
}
