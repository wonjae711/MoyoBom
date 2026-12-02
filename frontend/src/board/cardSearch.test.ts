import { describe, expect, it } from 'vitest'
import { searchCards } from './cardSearch'
import type { BoardItem } from './types'

let z = 0
function card(type: BoardItem['type'], fields: { title?: string; description?: string; source?: string; content?: string }): BoardItem {
  z += 1
  return {
    id: String(z),
    type,
    articleId: type === 'article' ? String(z) : null,
    article: type === 'article' ? ({ title: fields.title ?? '', description: fields.description ?? '', source: fields.source ?? '' } as BoardItem['article']) : null,
    content: fields.content ?? null,
    imageKey: null,
    x: 0,
    y: 0,
    rotation: 0,
    scale: 1,
    zIndex: z,
    createdBy: null,
    updatedAt: '',
    version: 1,
    arranged: false,
    locked: false,
  } as BoardItem
}

describe('보드 카드 검색', () => {
  const items = [
    card('article', { title: '반도체 수출 반등', description: '삼성전자와 SK하이닉스 실적이 개선됐다', source: '연합뉴스' }),
    card('memo', { content: '회의 메모\n반도체 규제 확인 필요' }),
    card('photo', { content: '' }),
    card('article', { title: '부동산 대책 발표', description: '정부가 반도체 클러스터 인근 주택 공급을 늘린다', source: '한겨레' }),
  ]

  it('제목·요약·언론사·메모·사진 설명에서 찾고, 제목에서 찾은 카드를 먼저', () => {
    expect(searchCards(items, '반도체').map((h) => [h.kind, h.title])).toEqual([
      ['기사', '반도체 수출 반등'],
      ['기사', '부동산 대책 발표'],
      ['메모', '회의 메모'],
    ])
    expect(searchCards(items, '한겨레').map((h) => h.title)).toEqual(['부동산 대책 발표'])
  })

  it('낱말이 모두 들어 있어야 하고 대소문자는 무시한다', () => {
    expect(searchCards(items, '반도체 규제').map((h) => h.kind)).toEqual(['메모'])
    expect(searchCards(items, 'sk하이닉스').length).toBe(1)
    expect(searchCards(items, '   ')).toEqual([])
    // 같은 글자의 호환 한자(U+F9E1)로 쓴 제목도 찾는다 (실제 수집 기사에 있음)
    const compat = [card('article', { title: '李대통령, 강릉 방문' }), card('article', { title: '李대통령, 성형 후기' })]
    expect(searchCards(compat, '李대통령').length).toBe(2)
  })

  it('찾은 낱말 둘레를 미리보기로 보여 주고, 설명 없는 사진은 자리 글자로는 찾지 않는다', () => {
    expect(searchCards(items, '규제')[0]!.snippet).toContain('반도체 규제')
    expect(searchCards(items, '사진')).toEqual([])
  })
})
