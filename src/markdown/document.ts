import { isWindowsPath } from '../platform';

/** Keep the bytes-as-text canonical until the user actually changes the document. */
export function editorText(source: string): string {
  return source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

export function preserveTextFormat(original: string, edited: string): string {
  const text = edited.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const withNewlines = original.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text;
  return (original.startsWith('\uFEFF') ? '\uFEFF' : '') + withNewlines;
}

export function applyUserEdit(original: string, previous: string, edited: string): string {
  // Merely mounting an editor or switching mode must never dirty a file.
  if (editorText(previous) === editorText(edited)) return previous;
  return preserveTextFormat(original, edited);
}

/**
 * Syntax that the Notion editor (Notion Markdown v2) cannot write back, so a save after any edit would lose it.
 * None is known now: unknown blocks and HTML are kept as raw source; Notion tags, colors, frontmatter and equations
 * round-trip; wiki links, footnotes, reference links, link/image titles, `:::` blocks and indented code are kept as
 * written (src/notion/markdown/extended.ts). Add a reason here, with a loss test in document.test.ts, for any new one.
 */
export function richEditLimitations(_source: string): string[] {
  return [];
}

export function resolveDocumentLink(documentPath: string, href: string): string | null {
  const target = resolveLocalLink(documentPath, href);
  return target && isMarkdownPath(target.path) ? target.path : null;
}

export const isMarkdownPath = (path: string) => /\.(?:md|markdown)$/i.test(path);

/** A relative or absolute link to a local file or folder: its path and the `#fragment` (without `#`, still encoded). */
export function resolveLocalLink(documentPath: string, href: string): { path: string; fragment: string | null } | null {
  if (/^[a-z][\w+.-]*:/i.test(href) || href.startsWith('//') || href.startsWith('#')) return null;
  const hash = href.indexOf('#');
  const fragment = hash === -1 ? null : href.slice(hash + 1) || null;
  const clean = href.split(/[?#]/)[0];
  if (!clean) return null;
  let decoded: string;
  try { decoded = decodeURIComponent(clean); } catch { return null; }
  if (isWindowsPath(documentPath)) { const path = resolveWindowsLink(documentPath, decoded); return path ? { path, fragment } : null; }
  const parts = (decoded.startsWith('/') ? decoded : `${documentPath.slice(0, documentPath.lastIndexOf('/'))}/${decoded}`).split('/');
  return { path: '/' + normalizePath(parts).join('/'), fragment };
}

function normalizePath(parts: string[]): string[] {
  const normalized: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') normalized.pop(); else normalized.push(part);
  }
  return normalized;
}

// Windows document (C:\… or \\server\share\…): `/` and `\` both separate; `..` stops at the drive or share root.
function resolveWindowsLink(documentPath: string, decoded: string): string | null {
  const root = /^(?:[A-Za-z]:|\\\\[^\\/]+[\\/][^\\/]+)(?=[\\/])/.exec(documentPath)?.[0];
  // `:` is never part of a Windows file name (drive or alternate data stream); a leading `\\` names another share.
  if (!root || decoded.includes(':') || /^[\\/]{2}/.test(decoded)) return null;
  const folder = /^[\\/]/.test(decoded) ? '' : documentPath.slice(root.length, Math.max(documentPath.lastIndexOf('/'), documentPath.lastIndexOf('\\')));
  return `${root}\\${normalizePath(`${folder}/${decoded}`.split(/[\\/]/)).join('\\')}`;
}
