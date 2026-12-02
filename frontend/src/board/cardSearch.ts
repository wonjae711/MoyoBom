import type { BoardItem } from './types'

/**
 * 보드 카드 검색 (2026-12-01 사용자 요청): 기사 제목·요약·언론사, 메모 내용, 사진 설명에서 찾는다.
 * 띄어쓴 낱말이 모두 들어 있는 카드만 (피드 검색 F-04와 같은 규칙), 대소문자·호환 한자 차이 무시.
 * 제목에서 찾은 카드를 먼저, 같으면 보드에 나중에 올린(맨 위) 카드부터
 */
export interface SearchHit {
  id: string
  kind: '기사' | '메모' | '사진'
  title: string
  /** 찾은 낱말 둘레의 짧은 글 (제목에서 찾았으면 요약 앞부분) */
  snippet: string
}

const SNIPPET = 60

/** 비교용 글자: 호환 한자(예: 기사 제목의 U+F9E1 李)·전각 문자를 같은 글자로 맞추고 대소문자 무시 */
const fold = (text: string) => text.normalize('NFKC').toLowerCase()

function words(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean)
}

function around(text: string, word: string): string {
  const plain = text.normalize('NFKC')
  const at = plain.toLowerCase().indexOf(word)
  if (at < 0) return plain.slice(0, SNIPPET)
  const start = Math.max(0, at - 20)
  return (start > 0 ? '…' : '') + plain.slice(start, start + SNIPPET)
}

export function searchCards(items: BoardItem[], query: string, limit = 30): SearchHit[] {
  const ws = words(query)
  if (ws.length === 0) return []
  const hits: { hit: SearchHit; inTitle: boolean; z: number }[] = []
  for (const item of items) {
    if (item.id.startsWith('tmp-')) continue
    const kind = item.type === 'article' ? '기사' : item.type === 'memo' ? '메모' : '사진'
    const title = item.type === 'article' ? (item.article?.title ?? '') : (item.content ?? '').split('\n')[0]!.trim()
    const body = item.type === 'article' ? [item.article?.description ?? '', item.article?.source ?? ''].join(' ') : (item.content ?? '')
    const all = fold(`${title} ${body}`)
    if (!ws.every((w) => all.includes(w))) continue
    const foldedTitle = fold(title)
    const inTitle = ws.every((w) => foldedTitle.includes(w))
    const firstInBody = ws.find((w) => !foldedTitle.includes(w))
    const snippet = item.type === 'article' ? around(item.article?.description ?? '', firstInBody ?? '') : firstInBody ? around(body, firstInBody) : ''
    hits.push({ hit: { id: item.id, kind, title: title || (kind === '사진' ? '설명 없는 사진' : '빈 메모'), snippet }, inTitle, z: item.zIndex })
  }
  hits.sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || b.z - a.z)
  return hits.slice(0, limit).map((h) => h.hit)
}
