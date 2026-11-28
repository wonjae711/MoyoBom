import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { UnauthorizedError, apiFetch, logoutSession, onUnauthorized } from '../api/client'
import { noteActivity, watchActivity } from './activity'
import { setRecentLogin } from './recentLogin'
import { AuthContext, type User } from './useAuth'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  // 로그인된 방식을 기억해 다음에 로그인 화면에 "최근 사용"으로 보여 준다 (소셜 로그인은 돌아온 뒤 /me로 확인)
  useEffect(() => {
    if (user && user.provider !== 'local') setRecentLogin(user.provider)
  }, [user])

  // 로그인 중에는 실제 입력이 있을 때만 세션(3시간)을 연장한다. 페이지를 연 것도 활동으로 본다
  const signedIn = user !== null
  useEffect(() => {
    if (!signedIn) return
    noteActivity()
    return watchActivity()
  }, [signedIn])

  useEffect(() => {
    // 쿠키가 남아 있으면 로그인 상태를 복원한다 (access token이 만료됐으면 apiFetch가 갱신을 시도)
    apiFetch<{ user: User }>('/api/auth/me')
      .then(({ user }) => setUser(user))
      .catch((error: unknown) => {
        if (!(error instanceof UnauthorizedError)) console.error(error)
        setUser(null)
      })
      .finally(() => setLoading(false))
    return onUnauthorized(() => setUser(null))
  }, [])

  // 서버에서 로그아웃이 끝난 뒤에만 화면을 로그아웃 상태로 바꾼다. 실패하면 에러를 던진다 (L-04)
  const logout = useCallback(async () => {
    await logoutSession()
    setUser(null)
  }, [])

  const value = useMemo(() => ({ user, loading, logout }), [user, loading, logout])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
