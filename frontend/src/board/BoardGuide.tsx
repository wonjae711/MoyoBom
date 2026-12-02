import { Icon } from '../ui/Icon'

/**
 * 빈 보드 첫 사용 안내 (2026-12-01 사용자 요청): 자료를 넣는 세 가지 방법을 바로 실행할 수 있는 버튼으로,
 * 그다음 할 수 있는 일(AI로 정리·연결선·타임라인)을 한 줄씩. 카드가 하나라도 생기면 사라진다
 */
export function BoardGuide({
  newsOpen,
  disabled,
  onNews,
  onLink,
  onMemo,
  onInvite,
}: {
  newsOpen: boolean
  disabled: boolean
  onNews: () => void
  onLink: () => void
  onMemo: () => void
  /** 소유자만 (초대 링크) */
  onInvite: (() => void) | null
}) {
  return (
    <div className="board-guide">
      <div className="board-guide__box" data-ui>
        <h2>첫 자료를 보드에 올려 보세요</h2>
        <p className="board-guide__lead">팀원과 함께 기사를 모으고, 이어 보고, AI로 이슈별로 정리하는 보드예요.</p>
        <ol className="board-guide__steps">
          <li>
            <span className="board-guide__no">1</span>
            <div>
              <b>뉴스에서 기사 가져오기</b>
              <small>왼쪽 뉴스의 기사를 보드로 끌어다 놓거나 "+ 추가"를 눌러요.</small>
            </div>
            {!newsOpen && (
              <button type="button" className="btn btn--xs" onClick={onNews}>
                <Icon name="panel" size={14} />
                뉴스 열기
              </button>
            )}
          </li>
          <li>
            <span className="board-guide__no">2</span>
            <div>
              <b>기사 링크 붙여넣기</b>
              <small>다른 곳에서 본 기사 주소를 넣으면 AI가 요약 카드로 만들어요.</small>
            </div>
            <button type="button" className="btn btn--xs" onClick={onLink} disabled={disabled}>
              <Icon name="link" size={14} />
              링크
            </button>
          </li>
          <li>
            <span className="board-guide__no">3</span>
            <div>
              <b>메모·사진 남기기</b>
              <small>생각이나 자료 사진을 카드로 남겨요. 사진은 보드에 끌어다 놓아도 돼요.</small>
            </div>
            <button type="button" className="btn btn--xs" onClick={onMemo} disabled={disabled}>
              <Icon name="memo" size={14} />
              메모
            </button>
          </li>
          {onInvite && (
            <li>
              <span className="board-guide__no">4</span>
              <div>
                <b>팀원 초대하기</b>
                <small>초대 링크를 보내면 같은 보드를 실시간으로 함께 편집해요.</small>
              </div>
              <button type="button" className="btn btn--xs btn--ghost" onClick={onInvite}>
                <Icon name="users" size={14} />
                초대
              </button>
            </li>
          )}
        </ol>
        <p className="board-guide__next">
          <Icon name="info" size={14} />
          <span>
            카드가 모이면 <b>AI로 정리</b>로 이슈별로 묶고, <b>연결선</b>으로 잇고, <b>타임라인</b>으로 흐름을 볼 수 있어요.
          </span>
        </p>
      </div>
    </div>
  )
}

/** 단축키·마우스 조작 안내 (도구 막대의 ? 버튼) */
const SHORTCUTS: [string, string][] = [
  ['Ctrl + F', '보드에서 카드 찾기'],
  ['빈 곳 드래그 · 휠', '화면 이동'],
  ['Ctrl + 휠', '확대·축소'],
  ['Shift·Ctrl + 클릭', '카드 여러 장 고르기'],
  ['Shift + 빈 곳 드래그', '범위 안 카드 고르기'],
  ['방향키 (Shift: 크게)', '고른 카드 옮기기'],
  ['[  ]', '카드 돌리기'],
  ['−  =', '카드 크기 줄이기·키우기'],
  ['Enter', '메모 수정 · 기사 미리보기'],
  ['Delete', '카드 지우기(한 번 더 확인) · 고른 연결선 지우기'],
  ['Esc', '선택 해제 · 연결선 모드 끝내기'],
]

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  return (
    <div className="board-help" role="dialog" aria-label="단축키 안내" data-ui>
      <div className="board-help__head">
        <b>단축키 · 조작 방법</b>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
          <Icon name="close" size={16} />
        </button>
      </div>
      <dl className="board-help__list">
        {SHORTCUTS.map(([keys, what]) => (
          <div key={keys}>
            <dt>
              <kbd>{keys}</kbd>
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
