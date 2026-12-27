import { useEffect, useRef, useState } from 'react';
import type { NativeDocument, ProposalAction, ProposalInfo } from '../native';
import { dragRegion } from '../titleBar';
import { ariaShortcut, isWindows } from '../platform';
import { hoverTip } from './HoverTip';

const actions = {
  start: ['드래프트 시작', '수정안은 이 기기에만 저장됩니다. 원본은 승인할 때까지 유지됩니다.'],
  request: ['검토 요청', '문서 옆 .markdaum 폴더에 수정안 전체와 작성자 이름을 저장합니다. 폴더 접근 권한이 있는 사람은 수정안을 읽을 수 있습니다. 별도 알림은 보내지 않습니다.'],
  approve: ['승인하고 원본에 반영', '현재 수정안으로 원본을 교체하고 드래프트를 종료합니다.'],
  return: ['반려', '원본을 유지하고 수정안을 반려 상태로 저장합니다. 작성자가 수정한 뒤 다시 검토를 요청할 수 있습니다.'],
  discard: ['드래프트 삭제', '원본은 그대로 유지합니다. 이 드래프트와 저장하지 않은 수정 내용이 삭제됩니다. 공유 중인 드래프트는 다른 사람에게도 사라집니다.'],
  preview: ['원본 보기', ''],
};
export type Prompt = keyof typeof actions;
type Decision = Exclude<ProposalAction, 'save'>;

/** `active`: this dialog is the one on screen (its tab is shown and nothing covers it). */
export function ProposalDialog({ action, document, active, onCancel, onConfirm }: {
  action: Prompt; document: NativeDocument; active: boolean; onCancel: () => void;
  onConfirm: (action: Decision, author: string) => void;
}) {
  const [author, setAuthor] = useState('');
  const [label, description] = actions[action];
  const approving = action === 'approve';
  const answer = useRef({ onCancel, onConfirm }); answer.current = { onCancel, onConfirm };
  // On the window, because a click beside the buttons takes focus out of the dialog. Only while the approval dialog is on screen.
  useEffect(() => {
    if (!approving || !active) return;
    const keyDown = (event: KeyboardEvent) => {
      if (event.shiftKey || event.altKey) return;
      const command = isWindows() ? event.ctrlKey && !event.metaKey : event.metaKey && !event.ctrlKey;
      const approve = command && (event.code === 'KeyD' || (!event.code && event.key.toLowerCase() === 'd'));
      const cancel = event.key === 'Escape' && !event.metaKey && !event.ctrlKey;
      if (!approve && !cancel) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.repeat || event.isComposing || event.keyCode === 229) return;
      if (approve) answer.current.onConfirm('approve', '');
      else answer.current.onCancel();
    };
    window.addEventListener('keydown', keyDown, true);
    return () => window.removeEventListener('keydown', keyDown, true);
  }, [approving, active]);
  return <div className="dialog-backdrop" {...dragRegion('')} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') onCancel(); }}>
    <form className={'dialog proposal-dialog ' + action} role="dialog" aria-modal="true" aria-label={label}
      onSubmit={e => { e.preventDefault(); if (action !== 'preview') onConfirm(action, author.trim()); }}>
      <h2>{label}</h2>
      <p>{document.name}</p>
      {description && <p>{description}</p>}
      {action === 'start' && <label>작성자<input autoFocus required maxLength={40} value={author}
        placeholder="이름 또는 팀에서 쓰는 별명" onChange={e => setAuthor(e.target.value)} /></label>}
      {action === 'preview' && <pre>{document.proposal?.preservedOriginal ?? document.reviewBase}</pre>}
      <div className="dialog-actions">
        <button className="button" type="button" onClick={onCancel} autoFocus={action !== 'start' && !approving}
          {...(approving ? { 'aria-keyshortcuts': 'Escape', ...hoverTip('취소', 'Esc') } : {})}>{action === 'preview' ? '닫기' : '취소'}</button>
        {action !== 'preview' && <button type="submit" className="button primary" disabled={action === 'start' && !author.trim()}
          autoFocus={approving} {...(approving ? { 'aria-keyshortcuts': ariaShortcut('Meta+D'), ...hoverTip(label, '⌘D') } : {})} onKeyDown={e => {
            if (!approving || e.key !== 'Enter') return;
            e.preventDefault();
            if (e.repeat || e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
            e.currentTarget.click();
          }}>{label}</button>}
      </div>
    </form>
  </div>;
}

export function ProposalBar({ info, disabled, prompt }: {
  info: ProposalInfo; disabled: boolean; prompt: (action: Prompt) => void;
}) {
  const status = info.conflict ? '판본 충돌' : { private: '이 기기에만 저장', requested: '검토 요청됨', returned: '반려됨' }[info.status];
  const date = new Date(info.updated / 1000).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return <div className={'proposal-bar' + (info.conflict ? ' conflict' : '')} aria-label="드래프트 상태">
    <strong>{status}</strong>
    <span className="proposal-author" title={info.author}>{info.ai ? 'AI' : info.author}</span>
    <span className="proposal-date">{date}</span>
    <span className="proposal-detail">{info.conflict ? '다른 이름으로 저장해 수정안을 보관하세요.' : info.preservedOriginal !== undefined ? '이전 검토 표시 포함' : '승인 전 원본 유지'}</span>
    <button className="button quiet" disabled={disabled} onClick={() => prompt('preview')}>원본 보기</button>
    {!info.conflict && (info.status === 'requested'
      ? <button className="button quiet" disabled={disabled} onClick={() => prompt('return')}>반려</button>
      : <button className="button review-jump" disabled={disabled} onClick={() => prompt('request')}>{info.status === 'returned' ? '다시 검토 요청' : '검토 요청'}</button>)}
    <button className="button quiet" disabled={disabled} onClick={() => prompt('discard')}>드래프트 삭제</button>
  </div>;
}
