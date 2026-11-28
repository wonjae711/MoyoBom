import type { Socket } from 'socket.io-client'
import { confirmSession } from '../api/client'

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
