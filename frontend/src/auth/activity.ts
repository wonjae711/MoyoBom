import { refreshSession } from '../api/client'

/**
 * 실제 활동 기준 3시간 로그아웃 (F-07, 2026-10-16 사용자 결정).
 * 서버는 refresh token을 활동 갱신할 때만 만료를 3시간 뒤로 미룬다. 이 모듈은 사람이 실제로 입력했을 때만
 * (누르기·키 입력·휠·터치) 최대 10분에 한 번 활동 갱신을 보낸다. 자동 요청·소켓 수신·타이머는 활동으로 세지 않는다.
 * 그래서 만료는 "마지막 입력 뒤 2시간 50분~3시간" 사이의 근사 유휴 기준이다.
 * 같은 브라우저의 다른 탭에서 활동해도 쿠키가 공용이라 이 탭의 세션도 이어진다(같은 사이트에서 활동 중으로 봄).
 */
export const ACTIVITY_REFRESH_INTERVAL_MS = 10 * 60 * 1000
/** 활동 갱신이 실패했을 때(오프라인 등) 다시 시도하기까지 */
export const ACTIVITY_RETRY_MS = 30 * 1000

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const

/** 마지막으로 활동 갱신을 보낸 시각. 처음(페이지를 연 직후)에는 첫 입력에서 바로 갱신한다 */
let lastExtendedAt = Number.NEGATIVE_INFINITY

/** 사용자 활동이 있었다 — 마지막 활동 갱신 뒤 10분이 지났으면 세션을 연장한다 */
export function noteActivity(now = Date.now()): void {
  if (now - lastExtendedAt < ACTIVITY_REFRESH_INTERVAL_MS) return
  lastExtendedAt = now
  void refreshSession({ activity: true }).then((ok) => {
    // 실패하면 곧 다시 시도한다. 세션이 정말 끝났으면 서버의 session:expired·REST 401이 로그아웃을 맡는다
    if (!ok) lastExtendedAt = now - ACTIVITY_REFRESH_INTERVAL_MS + ACTIVITY_RETRY_MS
  })
}

/** 실제 입력을 지켜본다. 그만 볼 때 부를 함수를 돌려준다 */
export function watchActivity(target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  const onInput = () => noteActivity()
  const options = { capture: true, passive: true }
  for (const type of ACTIVITY_EVENTS) target.addEventListener(type, onInput, options)
  return () => {
    for (const type of ACTIVITY_EVENTS) target.removeEventListener(type, onInput, options)
  }
}

/** 테스트용: 갱신 기록을 처음 상태로 */
export function resetActivityForTest(): void {
  lastExtendedAt = Number.NEGATIVE_INFINITY
}
