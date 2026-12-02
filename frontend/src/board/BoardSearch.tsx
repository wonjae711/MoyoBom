import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Icon } from '../ui/Icon'
import type { SearchHit } from './cardSearch'

/**
 * 보드 카드 검색 창 (도구 막대 아래). 입력하면 찾은 카드가 보드에서 밝게 보이고,
 * 결과를 누르거나 ↑↓·Enter로 고르면 그 카드를 선택하고 화면 가운데로 옮긴다. Esc로 닫기
 */
export function BoardSearch({
  query,
  hits,
  onQuery,
  onPick,
  onClose,
}: {
  query: string
  hits: SearchHit[]
  onQuery: (q: string) => void
  onPick: (id: string) => void
  onClose: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [active, setActive] = useState(0)
  const [lastQuery, setLastQuery] = useState(query)
  if (lastQuery !== query) {
    setLastQuery(query)
    setActive(0)
  }
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown' && hits.length > 0) {
      e.preventDefault()
      setActive((a) => (a + 1) % hits.length)
    } else if (e.key === 'ArrowUp' && hits.length > 0) {
      e.preventDefault()
      setActive((a) => (a - 1 + hits.length) % hits.length)
    } else if (e.key === 'Enter' && hits[active]) {
      e.preventDefault()
      onPick(hits[active].id)
    }
  }

  return (
    <div className="board-search" role="search" data-ui>
      <div className="board-search__field">
        <Icon name="search" size={16} />
        <input
          ref={input}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={onKey}
          placeholder="보드에서 카드 찾기 (기사 제목·요약·언론사, 메모, 사진 설명)"
          aria-label="보드에서 카드 찾기"
          aria-controls="board-search-results"
          aria-activedescendant={hits[active] ? `board-search-${hits[active].id}` : undefined}
        />
        {query && <span className="board-search__count">{hits.length >= 30 ? '30개 이상' : `${hits.length}개`}</span>}
        <button type="button" className="icon-btn" onClick={onClose} aria-label="검색 닫기" title="닫기 (Esc)">
          <Icon name="close" size={16} />
        </button>
      </div>
      {query.trim() && (
        <ul className="board-search__results" id="board-search-results" role="listbox" data-scroll>
          {hits.length === 0 && <li className="board-search__none">찾는 카드가 없어요. 다른 낱말로 찾아보세요.</li>}
          {hits.map((hit, i) => (
            <li
              key={hit.id}
              id={`board-search-${hit.id}`}
              role="option"
              aria-selected={i === active}
              className={`board-search__hit${i === active ? ' board-search__hit--on' : ''}`}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onPick(hit.id)}
            >
              <span className="board-search__kind">{hit.kind}</span>
              <span className="board-search__text">
                <b>{hit.title}</b>
                {hit.snippet && <small>{hit.snippet}</small>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
