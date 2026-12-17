import type { SharedData } from './shared';

export type TabMode = 'read' | 'edit' | 'source';
// Everything a tab needs to appear in another window (or to open a document in a new tab).
// `view` is set only for a tab linked to another window, so native code can move its link.
export type TabSeed = { tabId?: string; view?: string; session: SharedData | null; mode?: TabMode; scrollTop?: number };
export type TabInfo = { name: string | null; path: string | null; dirty: boolean; empty: boolean };

export const emptyInfo: TabInfo = { name: null, path: null, dirty: false, empty: true };

// ⌘1–⌘8 go to that tab; ⌘9 always goes to the last tab (like Chrome).
export function tabIndexForDigit(digit: number, count: number): number | null {
  if (count === 0 || digit < 1 || digit > 9) return null;
  if (digit === 9) return count - 1;
  return digit <= count ? digit - 1 : null;
}

export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = items.slice();
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item);
  return next;
}

// The tab to show after closing one: the one to its right, else to its left (like Chrome).
export function neighborAfterClose(ids: readonly string[], closing: string, active: string): string | null {
  if (closing !== active) return active;
  const index = ids.indexOf(closing);
  const rest = ids.filter(id => id !== closing);
  if (!rest.length) return null;
  return rest[Math.min(index, rest.length - 1)];
}

// Insertion index for a point on the tab strip: before the first tab whose middle is right of x.
export function insertIndexAt(x: number, tabs: readonly { left: number; width: number }[]): number {
  const index = tabs.findIndex(tab => x < tab.left + tab.width / 2);
  return index === -1 ? tabs.length : index;
}

export function tabTitle(info: TabInfo): string {
  if (info.empty || !info.name) return '새 탭';
  return info.name.replace(/\.(md|markdown)$/i, '') || info.name;
}
