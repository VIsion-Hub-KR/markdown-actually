import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bold, Check, ChevronDown, ChevronRight, Code, Columns2, Columns3, Columns4, Ellipsis, Heading1, Heading2, Heading3, Heading4, Italic, Lightbulb,
  Link, List, ListOrdered, ListTodo, Quote, Radical, RemoveFormatting, Sigma, SquareCode, Strikethrough, Type, Underline,
} from 'lucide-react';
import { toggleInlineMark, type InlineMarkName } from '../commands/marks';
import { turnInto, turnIntoColumns } from '../commands/turnInto';
import type { NotionBridge } from '../editor/bridge';
import { ColorMenu, COLOR_MENU_SIZE } from './ColorMenu';
import { applyColor, clearFormatting, leftBelow, toolbarInfo, toolbarPlacement, TURN_ITEMS, type Box, type Point, type ToolbarInfo, type TurnItem } from './inline';
import { boxOf, keepFocus, toOverlay, Tooltip, useHoverTip, viewport } from './inlineKit';
import { calloutDefaults, rememberColor } from './prefs';

// Selection toolbar (선택 도구). REA 본문 §3-4, 부록6C §2-1~§2-9, 검수3 T2~T4.
// Kept rows: 전환 / A·B·I·U·Tx / 링크·취소선·코드·√x·…. Left out (server features the app does not have):
// 댓글 ⌘⇧M, 이모지 반응, 편집 제안 ⌘⇧⌥X (row 4) and AI로 편집하기 (row 5) — so the card is 192×113 instead of 192×191.

/** Visible card: 192 wide; rows 8 / sep 40 / 45 / 77, padding 8 → 113 high with rows 4–5 left out. */
export const TOOLBAR_SIZE = { width: 192, height: 113 };
/** The toolbar is created 209~222ms after mouse up or Shift+arrow (부록6C §2-1, s56); then CSS fades it 0.1s after 0.03s. */
export const TOOLBAR_DELAY = 210;
const TURN_HOVER_DELAY = 320; // 부록6C §2-3: "일반 텍스트 ›"에 올린 뒤 약 320ms

export type ToolbarActions = {
  /** Link button: open the link popover under the button. */
  openLink(button: Box): void;
  /** √x: turn the selected text into an inline equation and open its editor. */
  insertEquation(): void;
  /** …: the block menu for the block (same card as ⋮⋮). */
  openBlockMenu(anchor: HTMLElement, blockPos: number): void;
};

const TURN_ICONS: Record<string, ReactNode> = {
  paragraph: <Type />, heading1: <Heading1 />, heading2: <Heading2 />, heading3: <Heading3 />, heading4: <Heading4 />,
  bulleted: <List />, numbered: <ListOrdered />, todo: <ListTodo />, toggle: <ChevronRight />, code_block: <SquareCode />, quote: <Quote />,
  callout: <Lightbulb />, equation: <Sigma />, toggle_heading1: <Heading1 />, toggle_heading2: <Heading2 />, toggle_heading3: <Heading3 />,
  toggle_heading4: <Heading4 />, columns2: <Columns2 />, columns3: <Columns3 />, columns4: <Columns4 />, columns5: <Columns4 />,
};

/** Viewport position of the visible card for the current selection. */
function placeToolbar(bridge: NotionBridge, info: ToolbarInfo): Point | null {
  const view = bridge.view;
  if (!view) return null;
  try {
    const end = view.coordsAtPos(info.to, -1);
    const start = view.coordsAtPos(info.from, 1);
    let multi: { columnRight: number; firstTop: number } | null = null;
    if (info.multiBlock) {
      const at = view.domAtPos(info.from).node;
      const element = (at.nodeType === 1 ? at as Element : at.parentElement)?.closest('.nb-content');
      multi = { columnRight: boxOf(view.dom).right, firstTop: element ? boxOf(element).top : start.top };
    }
    return toolbarPlacement({ left: end.left, right: end.left, top: end.top, bottom: end.bottom }, start.top, multi, TOOLBAR_SIZE, viewport(bridge.overlay()));
  } catch { return null; } // no layout
}

function TurnMenu({ bridge, position, current, onPick }: { bridge: NotionBridge; position: Point; current: string | null; onPick: (item: TurnItem) => void }) {
  return <div className="nb-submenu" role="menu" aria-label="전환" style={toOverlay(bridge, position)} onMouseDown={keepFocus}>
    <div className="nb-menu-scroll"><div className="nb-menu-group">
      {TURN_ITEMS.map(item => <div key={item.id} className="nb-menu-item" role="menuitem" data-active={item.id === current ? '' : undefined} onClick={() => onPick(item)}>
        <span className="nb-menu-icon">{TURN_ICONS[item.id]}</span>
        <span className="nb-menu-text">{item.label}</span>
        {item.id === current ? <Check className="nb-menu-check" /> : null}
      </div>)}
    </div></div>
  </div>;
}

export function SelectionToolbar({ bridge, actions, hideCodeShortcut, hideBoldShortcut }: { bridge: NotionBridge; actions: ToolbarActions; hideCodeShortcut?: boolean; hideBoldShortcut?: boolean }) {
  const [shown, setShown] = useState<{ info: ToolbarInfo; at: Point } | null>(null);
  const [menu, setMenu] = useState<'turn' | 'color' | null>(null);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const colorButton = useRef<HTMLButtonElement>(null);
  const turnTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const control = useRef({ dismiss: () => {} });
  const tips = useHoverTip();
  const tipsRef = useRef(tips);
  tipsRef.current = tips;

  useEffect(() => {
    const view = bridge.view;
    if (!view) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pointerDown = false;
    let dismissed: string | null = null;
    const keyOf = (info: ToolbarInfo) => `${info.from}:${info.to}`;
    const current = (): ToolbarInfo | null => {
      if (!view.editable) return null;
      const overlay = bridge.overlay();
      if (!view.hasFocus() && !(overlay && overlay.contains(document.activeElement))) return null;
      const info = toolbarInfo(view.state);
      return info && keyOf(info) !== dismissed ? info : null;
    };
    const hide = () => {
      clearTimeout(timer);
      timer = undefined;
      if (shownRef.current) { setShown(null); setMenu(null); tipsRef.current.hide(); }
    };
    const show = () => {
      const info = current();
      const at = info && placeToolbar(bridge, info);
      if (info && at) setShown({ info, at });
      else hide();
    };
    const evaluate = () => {
      if (pointerDown || !current()) { hide(); return; }
      clearTimeout(timer);
      if (shownRef.current) show(); // already visible: follow the selection at once
      else timer = setTimeout(show, TOOLBAR_DELAY);
    };
    control.current.dismiss = () => { const info = toolbarInfo(view.state); dismissed = info && keyOf(info); hide(); };
    const onPointerDown = () => { pointerDown = true; dismissed = null; hide(); }; // 다른 곳 클릭: 약 30ms 안에 제거, 페이드 없음
    const onPointerUp = () => { if (!pointerDown) return; pointerDown = false; evaluate(); };
    const onKeyDown = () => { dismissed = null; };
    const onFocusChange = () => setTimeout(evaluate, 0); // activeElement is updated after focusout
    const onResize = () => { if (shownRef.current) show(); };
    const unsubscribe = bridge.subscribe(event => { if (event === 'update') evaluate(); });
    view.dom.addEventListener('mousedown', onPointerDown);
    window.addEventListener('mouseup', onPointerUp, true);
    view.dom.addEventListener('keydown', onKeyDown, true);
    view.dom.addEventListener('focusout', onFocusChange);
    view.dom.addEventListener('focusin', onFocusChange);
    window.addEventListener('resize', onResize);
    return () => {
      clearTimeout(timer);
      unsubscribe();
      view.dom.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('mouseup', onPointerUp, true);
      view.dom.removeEventListener('keydown', onKeyDown, true);
      view.dom.removeEventListener('focusout', onFocusChange);
      view.dom.removeEventListener('focusin', onFocusChange);
      window.removeEventListener('resize', onResize);
    };
  }, [bridge]);

  // Esc with a submenu open closes only the submenu; the toolbar and the selection stay (부록6C §2-3).
  useEffect(() => {
    const frame = bridge.frame();
    if (!menu || !frame) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(null);
    };
    frame.addEventListener('keydown', onKey, true);
    return () => frame.removeEventListener('keydown', onKey, true);
  }, [bridge, menu]);
  useEffect(() => () => clearTimeout(turnTimer.current), []);

  if (!shown) return null;
  const { info, at } = shown;
  const run = (command: Parameters<NotionBridge['run']>[0]) => { bridge.run(command); };
  const format = (name: InlineMarkName, title: string, sub: string, icon: ReactNode) => <button
    type="button" className="nb-toolbar-btn" aria-label={title} aria-pressed={info.active[name]}
    onMouseDown={keepFocus} onClick={() => run(toggleInlineMark(name))} {...tips.bind(title, sub)}
  >{icon}</button>;
  const pickTurn = (item: TurnItem) => {
    // The whole block changes, the text selection stays and the toolbar closes (부록6C §2-3).
    if ('columns' in item.target) run(turnIntoColumns(item.target.columns));
    else run(turnInto(item.target.type === 'callout' ? { ...item.target, ...calloutDefaults() } : item.target, { select: 'keep' }));
    control.current.dismiss();
  };
  const pickColor = (kind: 'text' | 'background', value: string | null) => {
    run(applyColor(kind, value));
    if (value) rememberColor(value);
    setMenu(null); // 선택과 도구는 남습니다 (부록6C §2-4)
  };
  const colorName = info.color.text ?? undefined;
  const backgroundName = info.color.background?.replace(/_bg$/, '') ?? undefined;
  const turnable = info.turnId !== null; // e.g. a table cell has no 전환
  const colorAt = colorButton.current ? leftBelow(boxOf(colorButton.current), 4, COLOR_MENU_SIZE, viewport(bridge.overlay())) : at;
  const vp = viewport();
  const turnHeight = Math.min(TURN_ITEMS.length * 29 + 8, vp.height - 26);
  const turnAt = { left: at.left + TOOLBAR_SIZE.width - 8, top: Math.max(13, Math.min(at.top, vp.height - 13 - turnHeight)) }; // 도구 오른쪽 끝 −8 (겹침)

  return <>
    <div className="nb-toolbar" role="toolbar" aria-label="선택 도구" style={toOverlay(bridge, at)} onMouseDown={keepFocus}>
      <div className="nb-toolbar-row">
        <button
          type="button" className="nb-toolbar-btn is-wide" aria-haspopup="menu" aria-expanded={menu === 'turn'} aria-disabled={!turnable || undefined}
          onMouseDown={keepFocus}
          onClick={() => { if (turnable) setMenu(menu === 'turn' ? null : 'turn'); }}
          onMouseEnter={() => { clearTimeout(turnTimer.current); if (turnable) turnTimer.current = setTimeout(() => setMenu(open => open ?? 'turn'), TURN_HOVER_DELAY); }}
          onMouseLeave={() => clearTimeout(turnTimer.current)}
        ><span className="nb-toolbar-label">{info.blockLabel}</span><ChevronDown /></button>
      </div>
      <div className="nb-toolbar-sep" />
      <div className="nb-toolbar-row">
        <button
          ref={colorButton} type="button" className="nb-toolbar-btn" aria-label="텍스트 색" aria-haspopup="menu" aria-expanded={menu === 'color'}
          onMouseDown={keepFocus} onClick={() => { tips.hide(); setMenu(menu === 'color' ? null : 'color'); }} {...tips.bind('텍스트 색', '⌘⇧H')}
        ><span className="nb-toolbar-a" data-color={colorName} data-background={backgroundName}>A</span></button>
        {format('bold', '굵게', hideBoldShortcut ? '' : '⌘B', <Bold />)}
        {format('italic', '기울임꼴로 표시', '⌘I', <Italic />)}
        {format('underline', '밑줄', '⌘U', <Underline />)}
        <button type="button" className="nb-toolbar-btn is-narrow" aria-label="형식 초기화" onMouseDown={keepFocus} onClick={() => run(clearFormatting)} {...tips.bind('형식 초기화', '⌘⌥\\')}><RemoveFormatting /></button>
      </div>
      <div className="nb-toolbar-row">
        <button
          type="button" className="nb-toolbar-btn" aria-label="링크 추가" aria-pressed={info.active.link} aria-disabled={info.multiBlock || undefined}
          onMouseDown={keepFocus} onClick={event => { if (!info.multiBlock) { tips.hide(); actions.openLink(boxOf(event.currentTarget)); } }} {...tips.bind('링크 추가', '⌘K')}
        ><Link /></button>
        {format('strike', '취소선', '⌘⇧X or ⌘⇧S', <Strikethrough />)}
        {format('code', '코드로 표시', hideCodeShortcut ? '' : '⌘E', <Code />)}
        <button
          type="button" className="nb-toolbar-btn" aria-label="방정식으로 표시" aria-disabled={info.multiBlock || undefined}
          onMouseDown={keepFocus} onClick={() => { if (!info.multiBlock) { tips.hide(); actions.insertEquation(); } }} {...tips.bind('방정식으로 표시', '⌘⇧E')}
        ><Radical /></button>
        <button
          type="button" className="nb-toolbar-btn" aria-label="더 보기" aria-disabled={info.multiBlock || undefined}
          onMouseDown={keepFocus} onClick={event => { if (!info.multiBlock) { const anchor = event.currentTarget; control.current.dismiss(); actions.openBlockMenu(anchor, info.blockPos); } }}
        ><Ellipsis /></button>
      </div>
    </div>
    {menu === 'turn' ? <TurnMenu bridge={bridge} position={turnAt} current={info.turnId} onPick={pickTurn} /> : null}
    {menu === 'color' ? <ColorMenu bridge={bridge} position={colorAt} current={info.color} onPick={pickColor} /> : null}
    {tips.tip ? <Tooltip bridge={bridge} anchor={tips.tip.anchor} title={tips.tip.title} sub={tips.tip.sub} /> : null}
  </>;
}
