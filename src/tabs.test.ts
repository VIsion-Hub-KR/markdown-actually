import { describe, expect, it } from 'vitest';
import { insertIndexAt, moveItem, neighborAfterClose, tabIndexForDigit, tabTitle } from './tabs';

describe('tab helpers', () => {
  it('maps ⌘1–⌘8 to that tab and ⌘9 to the last tab', () => {
    expect(tabIndexForDigit(1, 3)).toBe(0);
    expect(tabIndexForDigit(3, 3)).toBe(2);
    expect(tabIndexForDigit(4, 3)).toBeNull();
    expect(tabIndexForDigit(9, 3)).toBe(2);
    expect(tabIndexForDigit(9, 12)).toBe(11);
    expect(tabIndexForDigit(1, 0)).toBeNull();
  });
  it('moves a tab to a new position', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
  });
  it('shows the right neighbor after closing the active tab, else the left one', () => {
    expect(neighborAfterClose(['a', 'b', 'c'], 'b', 'b')).toBe('c');
    expect(neighborAfterClose(['a', 'b', 'c'], 'c', 'c')).toBe('b');
    expect(neighborAfterClose(['a', 'b', 'c'], 'a', 'c')).toBe('c');
    expect(neighborAfterClose(['a'], 'a', 'a')).toBeNull();
  });
  it('finds where a dropped tab goes on the strip', () => {
    const tabs = [{ left: 0, width: 100 }, { left: 100, width: 100 }];
    expect(insertIndexAt(10, tabs)).toBe(0);
    expect(insertIndexAt(60, tabs)).toBe(1);
    expect(insertIndexAt(160, tabs)).toBe(2);
  });
  it('titles a tab by its file name without the extension', () => {
    expect(tabTitle({ name: '작업.md', path: '/작업.md', dirty: false, empty: false })).toBe('작업');
    expect(tabTitle({ name: null, path: null, dirty: false, empty: true })).toBe('새 탭');
  });
});
