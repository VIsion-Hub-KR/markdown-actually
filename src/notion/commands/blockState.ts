import type { Node as PMNode } from '@milkdown/kit/prose/model';
import type { Command } from '@milkdown/kit/prose/state';
import { targetContainers } from './selection';
import { isToggleLike } from './structure';

// ⌘Enter (check a to-do, open/close a toggle; nothing in code) and ⌘⌥⇧T (all toggles). REA §4-4, 부록6D D3-02, D4-02, 추가측정 L-26

/** ⌘Enter on to-dos and toggles; the caret stays. Code: consumed, nothing happens. */
export const toggleBlockState: Command = (state, dispatch) => {
  const refs = targetContainers(state);
  const changes: Array<{ pos: number; attrs: Record<string, unknown> }> = [];
  let code = false;
  for (const ref of refs) {
    const content = ref.node.firstChild!;
    if (content.type.name === 'todo') changes.push({ pos: ref.pos + 1, attrs: { ...content.attrs, checked: !content.attrs.checked } });
    else if (isToggleLike(content)) changes.push({ pos: ref.pos + 1, attrs: { ...content.attrs, open: !content.attrs.open } });
    else if (content.type.name === 'code_block') code = true;
  }
  if (!changes.length) return code;
  if (dispatch) {
    const tr = state.tr;
    for (const change of changes) tr.setNodeMarkup(change.pos, null, change.attrs);
    dispatch(tr);
  }
  return true;
};

/** ⌘⌥⇧T: open every toggle (and toggle heading) when any is closed, otherwise close them all. 부록6D D4 */
export const toggleAllToggles: Command = (state, dispatch) => {
  const toggles: Array<{ pos: number; node: PMNode }> = [];
  state.doc.descendants((node, pos) => {
    if (isToggleLike(node)) toggles.push({ pos, node });
    return !node.isTextblock;
  });
  if (!toggles.length) return false;
  const open = toggles.some(({ node }) => !node.attrs.open);
  if (dispatch) {
    const tr = state.tr;
    for (const { pos, node } of toggles) if (!!node.attrs.open !== open) tr.setNodeMarkup(pos, null, { ...node.attrs, open });
    dispatch(tr);
  }
  return true;
};
