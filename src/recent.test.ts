import { beforeEach, describe, expect, it, vi } from 'vitest';
import { folderLabel, forgetRecentFile, parentFolder, pathCrumbs, readRecentFiles, rememberRecentFile, RECENT_FILES_KEY } from './recent';

beforeEach(() => localStorage.clear());
describe('recent document persistence', () => {
  it('persists only the latest ten unique paths, newest first', () => {
    for (let i = 0; i < 12; i++) rememberRecentFile({ path: `/docs/${i}.md`, name: `${i}.md` });
    expect(readRecentFiles().map(file => file.path)).toEqual(['/docs/11.md','/docs/10.md','/docs/9.md','/docs/8.md','/docs/7.md','/docs/6.md','/docs/5.md','/docs/4.md','/docs/3.md','/docs/2.md']);
    rememberRecentFile({ path: '/docs/5.md', name: '5.md' });
    expect(readRecentFiles()[0].path).toBe('/docs/5.md');
    expect(readRecentFiles()).toHaveLength(10);
    expect(readRecentFiles().filter(file => file.path === '/docs/5.md')).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(RECENT_FILES_KEY)!)).toEqual(readRecentFiles());
  });
  it('ignores corrupt or invalid stored entries', () => {
    localStorage.setItem(RECENT_FILES_KEY, '{bad'); expect(readRecentFiles()).toEqual([]);
    localStorage.setItem(RECENT_FILES_KEY, JSON.stringify([null, { path: 'javascript:alert(1)', name:'bad' }, {path:'/ok.md',name:'ok.md'}, {path:'/ok.md',name:'duplicate'}]));
    expect(readRecentFiles()).toEqual([{path:'/ok.md',name:'ok.md'}]);
  });
  it('reads the latest stored list before another window adds a file', () => {
    rememberRecentFile({ path:'/first.md',name:'first.md' });
    rememberRecentFile({ path:'/second.md',name:'second.md' });
    rememberRecentFile({ path:'/third.md',name:'third.md' });
    expect(readRecentFiles().map(file => file.path)).toEqual(['/third.md','/second.md','/first.md']);
  });
  it('does not block opening a document if preferences cannot be saved', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    try { expect(() => rememberRecentFile({ path:'/first.md',name:'first.md' })).not.toThrow(); } finally { spy.mockRestore(); }
  });
  it('forgets one entry from the list and storage without touching the others', () => {
    rememberRecentFile({ path:'/first.md',name:'first.md' });
    rememberRecentFile({ path:'/second.md',name:'second.md' });
    rememberRecentFile({ path:'/third.md',name:'third.md' });
    expect(forgetRecentFile('/second.md').map(file => file.path)).toEqual(['/third.md','/first.md']);
    expect(readRecentFiles().map(file => file.path)).toEqual(['/third.md','/first.md']);
    expect(forgetRecentFile('/missing.md').map(file => file.path)).toEqual(['/third.md','/first.md']);
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    try { expect(forgetRecentFile('/first.md').map(file => file.path)).toEqual(['/third.md']); } finally { spy.mockRestore(); }
  });
  it('keeps absolute Windows drive and UNC paths and still drops relative ones', () => {
    localStorage.setItem(RECENT_FILES_KEY, JSON.stringify([
      { path: 'C:\\Users\\User\\Documents\\a.md', name: 'a.md' }, { path: 'd:/notes/b.markdown', name: 'b.markdown' }, { path: '\\\\server\\share\\팀\\c.md', name: 'c.md' },
      { path: 'C:relative.md', name: 'bad' }, { path: 'docs\\d.md', name: 'bad' }, { path: 'javascript:alert(1).md', name: 'bad' }, { path: 'C:\\Users\\User\\Documents\\a.md', name: 'duplicate' },
    ]));
    expect(readRecentFiles().map(file => file.path)).toEqual(['C:\\Users\\User\\Documents\\a.md', 'd:/notes/b.markdown', '\\\\server\\share\\팀\\c.md']);
    rememberRecentFile({ path: 'E:\\new.md', name: 'new.md' });
    expect(readRecentFiles().map(file => file.path)).toEqual(['E:\\new.md', 'C:\\Users\\User\\Documents\\a.md', 'd:/notes/b.markdown', '\\\\server\\share\\팀\\c.md']);
  });
  it('labels the parent folders with the path\'s own separator', () => {
    expect(folderLabel('/Users/me/Documents/영상/a.md')).toBe('Documents/영상');
    expect(folderLabel('/first.md')).toBe('/');
    expect(folderLabel('C:\\Users\\User\\Documents\\영상\\a.md')).toBe('Documents\\영상');
    expect(folderLabel('C:\\Docs\\a.md')).toBe('C:\\Docs');
    expect(folderLabel('C:\\a.md')).toBe('C:\\');
    expect(folderLabel('C:/Users/me/a.md')).toBe('Users/me');
    expect(folderLabel('\\\\server\\share\\팀\\a.md')).toBe('share\\팀');
    expect(parentFolder('/Users/me/a.md')).toBe('/Users/me');
    expect(parentFolder('/first.md')).toBe('/');
    expect(parentFolder('C:\\Users\\User\\Documents\\a.md')).toBe('C:\\Users\\User\\Documents');
    expect(parentFolder('C:\\a.md')).toBe('C:\\');
    expect(parentFolder('\\\\server\\share\\a.md')).toBe('\\\\server\\share');
  });
});

describe('status-bar path crumbs', () => {
  const view = (path: string) => pathCrumbs(path).map(c => `${c.label}=${c.path}${c.file ? '*' : ''}`);
  it('shortens the Mac home folder to ~ and keeps every folder clickable', () => {
    expect(view('/Users/me/Documents/영상/a.md')).toEqual(['~=/Users/me', 'Documents=/Users/me/Documents', '영상=/Users/me/Documents/영상', 'a.md=/Users/me/Documents/영상/a.md*']);
  });
  it('shows other Mac volumes from the first folder', () => {
    expect(view('/Volumes/NAS/a.md')).toEqual(['Volumes=/Volumes', 'NAS=/Volumes/NAS', 'a.md=/Volumes/NAS/a.md*']);
  });
  it('starts Windows paths at the drive and keeps the written separator', () => {
    expect(view('C:\\Users\\me\\a.md')).toEqual(['C:=C:\\', 'Users=C:\\Users', 'me=C:\\Users\\me', 'a.md=C:\\Users\\me\\a.md*']);
    expect(view('D:/notes/a.md')).toEqual(['D:=D:/', 'notes=D:/notes', 'a.md=D:/notes/a.md*']);
  });
  it('keeps a network share as one root piece', () => {
    expect(view('\\\\srv\\share\\docs\\a.md')).toEqual(['\\\\srv\\share=\\\\srv\\share', 'docs=\\\\srv\\share\\docs', 'a.md=\\\\srv\\share\\docs\\a.md*']);
  });
});
