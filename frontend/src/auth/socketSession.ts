import type { Socket } from 'socket.io-client'
import { confirmSession, refreshSession } from '../api/client'

/** 세션이 끝나(로그아웃·3시간 미사용) 서버가 소켓을 끊기 직전에 보내는 이벤트 (backend realtime/auth.ts) */
export const SESSION_EXPIRED_EVENT = 'session:expired'

/**
 * session:expired를 받으면 갱신으로 되살리려 하지 않고 지금 로그인 상태만 확인한다.
 * 다른 탭에서 새로 로그인했으면 다시 연결하고, 아니면 confirmSession이 화면을 로그아웃 상태로 바꾼다.
 */
export function watchSessionExpiry(socket: Pick<Socket, 'on' | 'connect'>): void {
  socket.on(SESSION_EXPIRED_EVENT, () => {
    void confirmSession().then((ok) => {
      if (ok) socket.connect()
    })
  })
}

/**
 * 연결 단계에서 인증이 거절되면(access token 만료) 자동 갱신 후 한 번 다시 연결한다 (F-07, Codex F-REV-01).
 * 연결에 성공하기 전까지 갱신은 한 번만 — 갱신이 실패하거나 갱신 뒤에도 거절되면 더 시도하지 않고 onFail을 부른다
 * (서버 미들웨어 거절은 socket.io가 스스로 재연결하지 않으므로 여기서 멈추면 반복도 멈춘다).
 * 돌려주는 함수를 소켓 정리 때 부른다 — 갱신을 기다리는 사이 화면이 내려가면 정리한 소켓을 다시 연결하지 않게 (Codex 리뷰)
 */
export function reconnectAfterRefresh(socket: Pick<Socket, 'on' | 'connect'>, onFail: () => void): () => void {
  let refreshed = false
  let stopped = false
  socket.on('connect', () => {
    refreshed = false
  })
  socket.on('connect_error', (error: Error) => {
    if (error.message !== 'unauthorized') return
    if (stopped) return
    if (refreshed) return onFail()
    refreshed = true
    void refreshSession().then((ok) => {
      if (stopped) return
      if (ok) socket.connect()
      else onFail()
    })
  })
  return () => {
    stopped = true
  }
}
