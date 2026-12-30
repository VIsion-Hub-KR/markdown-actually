import { ArrowDownToLine, Minus } from 'lucide-react';
import { type MouseEvent, useState } from 'react';
import { version as currentVersion } from '../../src-tauri/tauri.conf.json';
import type { UpdateState } from '../updates';
import { hoverTip } from './HoverTip';

const FOLDED_KEY = 'markdown:update-folded'; // the version whose card was folded
function foldedVersion(): string | null { try { return localStorage.getItem(FOLDED_KEY); } catch { return null; } }

const TITLES = { installed: '업데이트를 완료했습니다', available: '새 버전이 나왔습니다', downloading: '업데이트 다운로드 중', installing: '업데이트 설치 중', ready: '업데이트 준비 완료', failed: '업데이트하지 못했습니다' };

type Props = { update: UpdateState | null; onDownload: () => void; onRestart: () => void; onReleaseNotes: (version: string) => void };

// Lower right of the window. "–" folds it to a small button; it opens again by itself only for a newer version.
export function UpdateCard({ update, onDownload, onRestart, onReleaseNotes }: Props) {
  const [folded, setFolded] = useState(foldedVersion);
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!update || update.phase === 'none' || (update.phase === 'installed' && dismissed === update.version)) return null;
  const { phase, version, percent, message } = update;
  const fold = (value: string | null) => {
    setFolded(value);
    try { if (value) localStorage.setItem(FOLDED_KEY, value); else localStorage.removeItem(FOLDED_KEY); } catch { /* Preference is optional. */ }
  };
  const keepFocus = (event: MouseEvent) => event.preventDefault(); // typing goes on in the document
  const busy = phase === 'downloading' || phase === 'installing';
  const installed = phase === 'installed';
  if (!installed && folded === version) {
    const label = phase === 'downloading' ? `다운로드 중${percent === null ? '' : ` ${percent}%`}` : phase === 'ready' ? '다시 시작해 업데이트' : '업데이트';
    return <button className="update-chip" aria-label={`${label} 펼치기`} onMouseDown={keepFocus} onClick={() => fold(null)}><ArrowDownToLine size={14} />{label}</button>;
  }
  const changes = update.notes?.split('\n').map(line => line.trim()).filter(Boolean) ?? [];
  const text = phase === 'ready' ? '다시 시작하면 열어 둔 문서를 복원합니다. 저장하지 않은 문서는 먼저 저장 여부를 묻습니다.'
    : phase === 'failed' ? message ?? '잠시 뒤에 다시 시도해 주세요.'
    : null;
  return <section className="update-card" aria-label="업데이트">
    <header>
      <strong role="status">{TITLES[phase]}</strong>
      {!installed && <button className="update-fold" aria-label="업데이트 알림 접기" {...hoverTip('접기')} onMouseDown={keepFocus} onClick={() => fold(version)}><Minus size={16} /></button>}
    </header>
    <div className="update-version">마크다움 {!installed && <>v{currentVersion} → </>}<b>v{version}</b></div>
    {phase !== 'failed' && changes.length > 0 && <div className="update-changes">
      <h2>달라진 점</h2>
      <ul>{changes.map((line, index) => <li key={index}>{line}</li>)}</ul>
    </div>}
    {text && <p>{text}</p>}
    <button className="update-notes" onMouseDown={keepFocus} onClick={() => onReleaseNotes(version)}>{phase === 'failed' ? '릴리스 페이지에서 직접 받기' : '릴리스 노트'}</button>
    {busy && <>
      <div className="update-bar" role="progressbar" aria-label="다운로드" aria-valuemin={0} aria-valuemax={100} aria-valuenow={phase === 'installing' ? 100 : percent ?? undefined}><span style={{ width: `${phase === 'installing' ? 100 : percent ?? 0}%` }} /></div>
      <small>{phase === 'installing' ? '설치 중...' : percent === null ? '다운로드 중...' : `다운로드 중... ${percent}%`}</small>
    </>}
    {installed && <button className="update-action" onMouseDown={keepFocus} onClick={() => setDismissed(version)}>확인</button>}
    {phase === 'available' && <button className="update-action" onMouseDown={keepFocus} onClick={onDownload}>다운로드</button>}
    {phase === 'failed' && <button className="update-action" onMouseDown={keepFocus} onClick={onDownload}>다시 시도</button>}
    {phase === 'ready' && <button className="update-action" onMouseDown={keepFocus} onClick={onRestart}>다시 시작</button>}
  </section>;
}
