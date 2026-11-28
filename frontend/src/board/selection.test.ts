import { describe, expect, it } from 'vitest'
import { cardsInRect, lockState, selectMany, selectedIds, toggleInSelection, type Selection } from './selection'
import type { BoardItem } from './types'

const none: Selection = { selectedId: null, group: new Set() }

function card(id: string, x: number, y: number, locked = false): BoardItem {
  return {
    id,
    type: 'memo',
    articleId: null,
    article: null,
    content: 'x',
    imageKey: null,
    x,
    y,
    rotation: 0,
    scale: 1,
    zIndex: 1,
    createdBy: null,
    updatedAt: '',
    version: 1,
    arranged: false,
    locked,
  }
}

describe('[F-15] 여러 카드 선택', () => {
  it('Shift 클릭으로 더하면 2장부터 함께 고르기가 되고, 1장으로 줄면 보통 선택으로 돌아간다', () => {
    let s = toggleInSelection({ selectedId: '1', group: new Set() }, '2')
    expect(s).toEqual({ selectedId: null, group: new Set(['1', '2']) })
    s = toggleInSelection(s, '3')
    expect(selectedIds(s).sort()).toEqual(['1', '2', '3'])
    s = toggleInSelection(toggleInSelection(s, '3'), '2')
    expect(s).toEqual({ selectedId: '1', group: new Set() })
    expect(toggleInSelection(none, '5')).toEqual({ selectedId: '5', group: new Set() })
  })

  it('범위로 고르면 그 카드들로 바꾸거나(add=false) 더한다', () => {
    expect(selectMany({ selectedId: '9', group: new Set() }, ['1', '2'], false).group).toEqual(new Set(['1', '2']))
    expect(selectMany({ selectedId: '9', group: new Set() }, ['1'], true).group).toEqual(new Set(['9', '1']))
    expect(selectMany(none, [], false)).toEqual(none)
  })

  it('끈 사각형과 겹치는 저장된 카드만 고른다 (카드 좌표는 가운데)', () => {
    const items = [card('1', 0, 0), card('2', 1000, 1000), card('tmp-c1', 0, 0)]
    const heights = new Map([['1', 100]])
    // 카드 1: 가로 240 → x -120~120, 세로 100 → y -50~50
    expect(cardsInRect(items, heights, { x0: 100, y0: 40, x1: 300, y1: 300 })).toEqual(['1'])
    expect(cardsInRect(items, heights, { x0: 300, y0: 300, x1: 121, y1: 51 })).toEqual([])
    expect(cardsInRect(items, heights, { x0: -2000, y0: -2000, x1: 2000, y1: 2000 })).toEqual(['1', '2'])
  })

  it('고른 카드의 잠금 상태: 없음·전부·섞임', () => {
    const items = [card('1', 0, 0), card('2', 0, 0, true), card('3', 0, 0, true)]
    expect(lockState(items, ['1'])).toBe('none')
    expect(lockState(items, ['2', '3'])).toBe('all')
    expect(lockState(items, ['1', '2'])).toBe('mixed')
  })
})
