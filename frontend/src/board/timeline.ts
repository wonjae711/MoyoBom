import type { TimelineEntry } from './api'

const DAY = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short' })

/** YYYY-MM-DD(한국 날짜) → "11월 28일 (토)" */
export function dayLabel(day: string): string {
  return DAY.format(new Date(`${day}T12:00:00+09:00`))
}

/** 날짜별로 묶는다 (서버가 준 순서 그대로) */
export function groupByDay(entries: TimelineEntry[]): { day: string; entries: TimelineEntry[] }[] {
  const groups: { day: string; entries: TimelineEntry[] }[] = []
  for (const entry of entries) {
    const last = groups.at(-1)
    if (last && last.day === entry.day) last.entries.push(entry)
    else groups.push({ day: entry.day!, entries: [entry] })
  }
  return groups
}
