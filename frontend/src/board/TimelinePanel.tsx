import { useEffect, useState } from 'react'
import { ApiError } from '../api/client'
import { Icon } from '../ui/Icon'
import { getTimeline, type Timeline, type TimelineEntry, type TimelineScope } from './api'
import { dayLabel, groupByDay } from './timeline'

interface Props {
  boardId: string
  scope: TimelineScope
  /** 무엇의 타임라인인지 (보드 전체·고른 카드 N장·이슈 이름) */
  label: string
  /** 보드 카드가 바뀌면 달라지는 값 — 바뀌면 다시 계산한다 */
  refreshKey: string
  /** 카드를 보드에서 선택하고 화면 가운데로. 이미 지워진 카드면 false */
  onShowCard: (itemId: string) => boolean
  /** 타임라인에 나온 카드(기사·이은 메모) — 보드에서 강조 */
  onCards: (itemIds: Set<string> | null) => void
}

const TIME = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false })

/**
 * 이슈 타임라인 (F-14): 기사 카드를 발행 시각 순서로 보여 준다. 연 때마다·보드가 바뀔 때마다 서버가 새로 계산하고 저장하지 않는다.
 * 날짜·시각은 한국 시간. 연결선으로 기사에 이은 메모는 그 기사 아래에. 발행일이 없는 기사는 맨 아래 "발행일 미상"
 */
export function TimelinePanel({ boardId, scope, label, refreshKey, onShowCard, onCards }: Props) {
  const [timeline, setTimeline] = useState<Timeline | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const [missing, setMissing] = useState<Set<string>>(new Set())
  const scopeKey = JSON.stringify(scope)

  useEffect(() => {
    let alive = true
    // 카드를 연달아 옮기거나 추가할 때마다 부르지 않게 잠깐 기다린다
    const timer = setTimeout(() => {
      setLoading(true)
      getTimeline(boardId, JSON.parse(scopeKey) as TimelineScope)
        .then((result) => {
          if (!alive) return
          setTimeline(result)
          setError(null)
          setMissing(new Set())
        })
        .catch((e: unknown) => {
          if (alive) setError(e instanceof ApiError ? e.message : '타임라인을 만들지 못했어요. 다시 시도해 주세요.')
        })
        .finally(() => alive && setLoading(false))
    }, 300)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [boardId, scopeKey, refreshKey, attempt])

  // 보드에서 타임라인 카드를 강조 (패널을 닫으면 해제)
  useEffect(() => {
    if (!timeline) return onCards(null)
    const ids = new Set<string>()
    for (const e of [...timeline.entries, ...timeline.undated]) {
      e.itemIds.forEach((id) => ids.add(id))
      e.memos.forEach((m) => ids.add(m.itemId))
    }
    onCards(ids)
  }, [timeline, onCards])
  useEffect(() => () => onCards(null), [onCards])

  const show = (itemId: string) => {
    if (!onShowCard(itemId)) setMissing((prev) => new Set(prev).add(itemId))
  }

  const count = timeline ? timeline.entries.length + timeline.undated.length : 0

  return (
    <div className="side__body timeline">
      <div className="timeline__head">
        <p className="timeline__desc">
          <b>{label}</b>의 기사를 발행 시각 순서로 보여 줘요. 보드 배치는 바뀌지 않아요.
        </p>
        <button
          type="button"
          className="icon-btn"
          onClick={() => setAttempt((n) => n + 1)}
          disabled={loading}
          aria-label="타임라인 다시 만들기"
          title="다시 만들기"
        >
          <Icon name="refresh" />
        </button>
      </div>

      {error && (
        <div className="notice notice--err" role="alert">
          {error}{' '}
          <button type="button" className="text-btn" onClick={() => setAttempt((n) => n + 1)}>
            다시 시도
          </button>
        </div>
      )}
      {loading && !timeline && !error && <div className="timeline__empty">타임라인을 만드는 중…</div>}

      {timeline && count === 0 && (
        <div className="timeline__empty">
          {scope.kind === 'board' ? '보드에 기사 카드가 아직 없어요.' : '고른 카드 중 기사 카드가 없어요.'}
        </div>
      )}

      {timeline && (timeline.skipped.notArticle > 0 || timeline.skipped.missing > 0) && (
        <p className="timeline__note">
          {timeline.skipped.notArticle > 0 &&
            `기사가 아닌 카드 ${timeline.skipped.notArticle}장은 빼고 보여 줘요. 메모는 연결선으로 기사에 잇고 그 기사도 함께 고르면 기사 아래에 보여요. `}
          {timeline.skipped.missing > 0 && `그 사이 지워진 카드 ${timeline.skipped.missing}장은 뺐어요.`}
        </p>
      )}

      {timeline && (
        <ol className="timeline__days" aria-busy={loading}>
          {groupByDay(timeline.entries).map((group) => (
            <li key={group.day} className="timeline__day">
              <h3 className="timeline__day-title">{dayLabel(group.day)}</h3>
              <ol className="timeline__entries">
                {group.entries.map((entry) => (
                  <Entry key={entry.articleId} entry={entry} missing={missing} onShow={show} />
                ))}
              </ol>
            </li>
          ))}
          {timeline.undated.length > 0 && (
            <li className="timeline__day">
              <h3 className="timeline__day-title">발행일 미상</h3>
              <p className="timeline__note">기사 페이지에 발행 시각이 없어 순서에 넣지 않았어요 (수집 시각으로 대신하지 않아요).</p>
              <ol className="timeline__entries">
                {timeline.undated.map((entry) => (
                  <Entry key={entry.articleId} entry={entry} missing={missing} onShow={show} />
                ))}
              </ol>
            </li>
          )}
        </ol>
      )}
    </div>
  )
}

function Entry({ entry, missing, onShow }: { entry: TimelineEntry; missing: Set<string>; onShow: (itemId: string) => void }) {
  const card = entry.itemIds[0]!
  return (
    <li className="timeline__entry">
      <span className="timeline__dot" aria-hidden="true" />
      <div className="timeline__meta">
        {entry.publishedAt && <time dateTime={entry.publishedAt}>{TIME.format(new Date(entry.publishedAt))}</time>}
        <span>{entry.source}</span>
        {entry.itemIds.length > 1 && <span>보드에 {entry.itemIds.length}장</span>}
      </div>
      <div className="timeline__title" title={entry.title}>
        {entry.title}
      </div>
      <div className="timeline__actions">
        <button type="button" className="text-btn" onClick={() => onShow(card)} disabled={missing.has(card)}>
          {missing.has(card) ? '보드에서 지워진 카드' : '보드에서 보기'}
        </button>
        {entry.originalLink && (
          <a href={entry.originalLink} target="_blank" rel="noopener noreferrer">
            원문
          </a>
        )}
      </div>
      {entry.memos.length > 0 && (
        <ul className="timeline__memos">
          {entry.memos.map((memo) => (
            <li key={memo.itemId}>
              <button type="button" className="timeline__memo" onClick={() => onShow(memo.itemId)} disabled={missing.has(memo.itemId)}>
                <Icon name="memo" size={14} />
                <span>{memo.content || '내용 없음'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}
