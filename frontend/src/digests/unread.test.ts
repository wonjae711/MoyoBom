// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** socket.io-client 흉내: 테스트가 connect·connect_error를 직접 일으킨다 */
const fakeSocket = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void
  const handlers = new Map<string, Handler[]>()
  return {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler])
    },
    fire(event: string, ...args: unknown[]) {
      handlers.get(event)?.forEach((h) => h(...args))
    },
    reset() {
      handlers.clear()
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
  }
})
vi.mock('socket.io-client', () => ({ io: () => fakeSocket }))

const { useDigestSubscription } = await import('./unread')

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

/** 주소별로 응답을 정하는 fetch — 요청 주소를 기록한다 */
function serve(routes: { refresh: () => Response; me?: () => Response }) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/auth/refresh')) return routes.refresh()
    if (url.startsWith('/api/auth/me')) return (routes.me ?? (() => json({ error: 'x' }, 401)))()
    return json({ digests: [], nextCursor: null, unread: 0 })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

const calls = (fn: ReturnType<typeof serve>, path: string) => fn.mock.calls.filter(([u]) => String(u).startsWith(path)).length

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

const unauthorized = () => act(() => fakeSocket.fire('connect_error', new Error('unauthorized')))

describe('useDigestSubscription — 소켓 인증 거절 뒤 복구 (Codex F-REV-01)', () => {
  beforeEach(() => {
    fakeSocket.reset()
    fakeSocket.connect.mockClear()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('access 만료로 거절되면 갱신하고 다시 연결한다', async () => {
    const fetch = serve({ refresh: () => json({ ok: true }) })
    renderHook(() => useDigestSubscription(() => {}))
    unauthorized()
    await flush()
    expect(calls(fetch, '/api/auth/refresh')).toBe(1)
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1)

    // 다시 연결되면 안 읽은 개수를 새로 받는다
    act(() => fakeSocket.fire('connect'))
    await flush()
    expect(calls(fetch, '/api/digests')).toBeGreaterThanOrEqual(1)
  })

  it('갱신이 실패하면 다시 연결하지 않고 로그인 상태를 확인한다', async () => {
    const fetch = serve({ refresh: () => json({ error: 'x' }, 401) })
    renderHook(() => useDigestSubscription(() => {}))
    unauthorized()
    await flush()
    expect(fakeSocket.connect).not.toHaveBeenCalled()
    expect(calls(fetch, '/api/auth/me')).toBe(1)
  })

  it('갱신 뒤에도 거절되면 더 갱신하지 않는다 (무한 반복 방지)', async () => {
    const fetch = serve({ refresh: () => json({ ok: true }) })
    renderHook(() => useDigestSubscription(() => {}))
    unauthorized()
    await flush()
    unauthorized()
    await flush()
    unauthorized()
    await flush()
    // 소켓 재연결은 첫 갱신 뒤 1번뿐 — 이후 거절은 로그인 확인만 한다(확인이 스스로 연결을 다시 일으키지 않음)
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1)
    expect(calls(fetch, '/api/auth/me')).toBeGreaterThan(0)
  })

  it('연결에 성공하면 다음 만료 때 다시 한 번 갱신할 수 있다', async () => {
    const fetch = serve({ refresh: () => json({ ok: true }) })
    renderHook(() => useDigestSubscription(() => {}))
    unauthorized()
    await flush()
    act(() => fakeSocket.fire('connect'))
    unauthorized()
    await flush()
    expect(calls(fetch, '/api/auth/refresh')).toBe(2)
    expect(fakeSocket.connect).toHaveBeenCalledTimes(2)
  })

  it('갱신을 기다리는 사이 화면이 내려가면 정리한 소켓을 다시 연결하지 않는다 (Codex 리뷰)', async () => {
    let finish!: (res: Response) => void
    const pending = new Promise<Response>((resolve) => (finish = resolve))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => (String(input).startsWith('/api/auth/refresh') ? pending : json({}))))
    const { unmount } = renderHook(() => useDigestSubscription(() => {}))
    unauthorized()
    unmount()
    finish(json({ ok: true }))
    await flush()
    expect(fakeSocket.disconnect).toHaveBeenCalled()
    expect(fakeSocket.connect).not.toHaveBeenCalled()
  })

  it('인증 외 연결 오류는 갱신하지 않는다 (socket.io가 스스로 재연결)', async () => {
    const fetch = serve({ refresh: () => json({ ok: true }) })
    renderHook(() => useDigestSubscription(() => {}))
    act(() => fakeSocket.fire('connect_error', new Error('xhr poll error')))
    await flush()
    expect(calls(fetch, '/api/auth/refresh')).toBe(0)
    expect(fakeSocket.connect).not.toHaveBeenCalled()
  })
})
