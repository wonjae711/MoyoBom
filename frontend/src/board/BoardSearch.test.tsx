// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoardSearch } from './BoardSearch'
import type { SearchHit } from './cardSearch'

const hits: SearchHit[] = [
  { id: '1', kind: '기사', title: '반도체 수출 반등', snippet: '' },
  { id: '2', kind: '메모', title: '회의 메모', snippet: '반도체 규제' },
]

afterEach(cleanup)

describe('보드 카드 검색 창', () => {
  it('입력칸에 바로 초점, ↑↓·Enter로 고르고 Esc로 닫는다', () => {
    const onPick = vi.fn()
    const onClose = vi.fn()
    render(<BoardSearch query="반도체" hits={hits} onQuery={() => {}} onPick={onPick} onClose={onClose} />)
    const input = screen.getByRole('textbox', { name: '보드에서 카드 찾기' })
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith('2')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPick).toHaveBeenLastCalledWith('1')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('결과를 누르면 그 카드로, 없으면 안내', () => {
    const onPick = vi.fn()
    const { rerender } = render(<BoardSearch query="반도체" hits={hits} onQuery={() => {}} onPick={onPick} onClose={() => {}} />)
    fireEvent.click(screen.getByText('회의 메모'))
    expect(onPick).toHaveBeenCalledWith('2')
    rerender(<BoardSearch query="없는말" hits={[]} onQuery={() => {}} onPick={onPick} onClose={() => {}} />)
    expect(screen.getByText(/찾는 카드가 없어요/)).toBeTruthy()
  })
})
