import { boundsOf } from './cardLayout'
import type { BoardItem } from './types'

/**
 * 여러 카드 선택 (F-15). 선택은 두 가지로 표현한다:
 * - selectedId: 카드 메뉴(자세히·수정·삭제·잠금)를 띄우는 한 장
 * - group: Shift·Ctrl(⌘)로 함께 고른 카드들 (2장 이상일 때만 쓰고, 1장으로 줄면 selectedId로 돌아간다)
 */
export interface Selection {
  selectedId: string | null
  group: Set<string>
}

/** 지금 고른 카드 전체 */
export function selectedIds(selection: Selection): string[] {
  if (selection.group.size > 0) return [...selection.group]
  return selection.selectedId ? [selection.selectedId] : []
}

/** Shift·Ctrl(⌘) 클릭: 고른 카드에 더하거나 뺀다 */
export function toggleInSelection(selection: Selection, id: string): Selection {
  const ids = new Set(selectedIds(selection))
  if (ids.has(id)) ids.delete(id)
  else ids.add(id)
  return collapse(ids)
}

/** 범위로 고르기 — Shift를 누른 채면 이미 고른 카드에 더한다 */
export function selectMany(selection: Selection, ids: string[], add: boolean): Selection {
  return collapse(new Set([...(add ? selectedIds(selection) : []), ...ids]))
}

function collapse(ids: Set<string>): Selection {
  if (ids.size >= 2) return { selectedId: null, group: ids }
  return { selectedId: [...ids][0] ?? null, group: new Set() }
}

/** 화면에서 끈 사각형(보드 좌표)과 겹치는 카드. 저장 전 카드(임시·새 메모)는 고르지 않는다 */
export function cardsInRect(
  items: BoardItem[],
  heights: Map<string, number>,
  rect: { x0: number; y0: number; x1: number; y1: number },
): string[] {
  const x0 = Math.min(rect.x0, rect.x1)
  const x1 = Math.max(rect.x0, rect.x1)
  const y0 = Math.min(rect.y0, rect.y1)
  const y1 = Math.max(rect.y0, rect.y1)
  return items
    .filter((item) => /^\d+$/.test(item.id))
    .filter((item) => {
      const b = boundsOf([item], heights)!
      return b.x0 <= x1 && b.x1 >= x0 && b.y0 <= y1 && b.y1 >= y0
    })
    .map((item) => item.id)
}

/** 고른 카드들의 잠금 상태 — 선택 막대에 "잠그기"/"잠금 풀기"를 보여 줄지 */
export function lockState(items: BoardItem[], ids: string[]): 'none' | 'all' | 'mixed' {
  const set = new Set(ids)
  const picked = items.filter((item) => set.has(item.id))
  const locked = picked.filter((item) => item.locked).length
  return locked === 0 ? 'none' : locked === picked.length ? 'all' : 'mixed'
}
