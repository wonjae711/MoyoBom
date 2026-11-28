import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiFetch, confirmSession, onUnauthorized, refreshSession } from '../api/client'
import {
  ACTIVITY_REFRESH_INTERVAL_MS,
  ACTIVITY_RETRY_MS,
  noteActivity,
  resetActivityForTest,
  watchActivity,
} from './activity'
import { SESSION_EXPIRED_EVENT, watchSessionExpiry } from './socketSession'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/** 보낸 refresh 요청의 activity 값 목록 */
function mockServer(respond: (url: string) => Response = () => json({ user: {} })) {
  const refreshes: boolean[] = []
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/auth/refresh') refreshes.push((JSON.parse(String(init?.body)) as { activity: boolean }).activity)
    return respond(url)
  })
  vi.stubGlobal('fetch', fn)
  return { fn, refreshes }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => resetActivityForTest())
afterEach(() => vi.unstubAllGlobals())

describe('실제 활동 기준 3시간 — 화면 쪽 (F-07)', () => {
  it('첫 입력에서 바로 활동 갱신하고, 그 뒤 10분 안의 입력은 다시 보내지 않는다', async () => {
    const { refreshes } = mockServer()
    noteActivity(1_000_000)
    await flush()
    noteActivity(1_000_000 + ACTIVITY_REFRESH_INTERVAL_MS - 1)
    await flush()
    expect(refreshes).toEqual([true])

    noteActivity(1_000_000 + ACTIVITY_REFRESH_INTERVAL_MS)
    await flush()
    expect(refreshes).toEqual([true, true])
  })

  it('활동 갱신이 실패하면 10분이 아니라 30초 뒤 입력에서 다시 시도한다', async () => {
    const { refreshes } = mockServer(() => json({}, 401))
    noteActivity(0)
    await flush()
    noteActivity(ACTIVITY_RETRY_MS - 1)
    await flush()
    expect(refreshes).toHaveLength(1)
    noteActivity(ACTIVITY_RETRY_MS)
    await flush()
    expect(refreshes).toHaveLength(2)
  })

  it('누르기·키 입력·휠·터치만 활동으로 센다 — 마우스가 지나가거나 화면이 받는 이벤트는 세지 않는다', async () => {
    const { refreshes } = mockServer()
    const target = new EventTarget()
    const stop = watchActivity(target as unknown as Window)
    target.dispatchEvent(new Event('mousemove'))
    target.dispatchEvent(new Event('focus'))
    await flush()
    expect(refreshes).toEqual([])

    target.dispatchEvent(new Event('keydown'))
    await flush()
    expect(refreshes).toEqual([true])

    stop()
    resetActivityForTest()
    target.dispatchEvent(new Event('pointerdown'))
    await flush()
    expect(refreshes).toEqual([true])
  })

  it('401로 일어나는 자동 갱신은 세션을 연장하지 않는 갱신이다 (방치한 탭의 자동 요청이 세션을 늘리지 않게)', async () => {
    let calls = 0
    const { refreshes } = mockServer((url) => {
      if (url === '/api/auth/refresh') return json({ user: {} })
      return ++calls === 1 ? json({}, 401) : json({ articles: [] })
    })
    await apiFetch('/api/articles')
    expect(refreshes).toEqual([false])
  })

  it('자동 갱신과 활동 갱신이 겹치면 한 번에 하나씩 보낸다 (같은 refresh token을 두 번 쓰지 않게)', async () => {
    const order: string[] = []
    let release!: () => void
    const firstDone = new Promise<void>((resolve) => (release = resolve))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const { activity } = JSON.parse(String(init?.body)) as { activity: boolean }
        order.push(`start:${activity}`)
        if (!activity) await firstDone
        order.push(`end:${activity}`)
        return json({ user: {} })
      }),
    )
    const auto = refreshSession()
    const activity = refreshSession({ activity: true })
    await flush()
    release()
    expect(await Promise.all([auto, activity])).toEqual([true, true])
    expect(order).toEqual(['start:false', 'end:false', 'start:true', 'end:true'])
  })

  describe('소켓 session:expired', () => {
    function fakeSocket() {
      const handlers = new Map<string, () => void>()
      return {
        on: vi.fn((event: string, handler: () => void) => void handlers.set(event, handler)),
        connect: vi.fn(),
        fire: (event: string) => handlers.get(event)?.(),
      }
    }

    it('세션이 정말 끝났으면 되살리지 못하고 화면을 로그아웃 상태로 바꾼다', async () => {
      mockServer(() => json({}, 401))
      const loggedOut = vi.fn()
      const off = onUnauthorized(loggedOut)
      const socket = fakeSocket()
      watchSessionExpiry(socket as never)
      socket.fire(SESSION_EXPIRED_EVENT)
      await vi.waitFor(() => expect(loggedOut).toHaveBeenCalled())
      expect(socket.connect).not.toHaveBeenCalled()
      off()
    })

    it('다른 탭에서 새로 로그인해 쿠키가 살아 있으면 다시 연결한다', async () => {
      mockServer(() => json({ user: { id: '1' } }))
      const socket = fakeSocket()
      watchSessionExpiry(socket as never)
      socket.fire(SESSION_EXPIRED_EVENT)
      await vi.waitFor(() => expect(socket.connect).toHaveBeenCalled())
      expect(await confirmSession()).toBe(true)
    })
  })
})
