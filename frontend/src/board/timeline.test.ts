import { describe, expect, it } from 'vitest'
import type { TimelineEntry } from './api'
import { dayLabel, groupByDay } from './timeline'

const entry = (articleId: string, day: string): TimelineEntry => ({
  articleId,
  itemIds: [articleId],
  title: articleId,
  source: '한겨레',
  originalLink: '',
  publishedAt: `${day}T00:00:00Z`,
  day,
  memos: [],
})

describe('[F-14] 타임라인 날짜', () => {
  it('한국 날짜를 "11월 28일 (토)"처럼 보여 준다', () => {
    expect(dayLabel('2026-11-28')).toBe('11월 28일 (토)')
  })

  it('서버가 준 순서 그대로 날짜별로 묶는다', () => {
    const groups = groupByDay([entry('1', '2026-11-27'), entry('2', '2026-11-27'), entry('3', '2026-11-28')])
    expect(groups.map((g) => [g.day, g.entries.map((e) => e.articleId)])).toEqual([
      ['2026-11-27', ['1', '2']],
      ['2026-11-28', ['3']],
    ])
  })
})
