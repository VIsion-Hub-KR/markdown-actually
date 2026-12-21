import { Fragment, type Mark, type Node as PMNode, type Schema } from '@milkdown/kit/prose/model';
import { normalizeColor, notionSchema } from '../schema';
import { footnoteRefEnd, labelKey, TITLE_AT, validLabel, wikiLinkEnd, type LinkDefinitions, type LinkRef } from './extended';

// Rich text ⇄ Notion Markdown v2 inline syntax. REA 부록2 §4-1 (marks), §5-2 (escapes).
// Reads tag forms (<b>, <span color>) and Markdown forms (**, *, ~~, `); writes tag forms.

export const INLINE_TAGS = new Set([
  'b', 'strong', 'i', 'em', 's', 'del', 'strike', 'u', 'code', 'span', 'br', 'a', 'date', 'link-preview',
  'sup', 'sub', 'mark', 'kbd', 'img', 'small', 'abbr', 'time', 'q', 'cite', 'font', 'ins', 'var', 'samp',
]);
export const isInlineTag = (name: string) => INLINE_TAGS.has(name) || name.startsWith('mention');

// Open/close tag with quoted attribute values.
const TAG_RE = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=/>"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"'=`]+))?)*)\s*(\/?)>/y;

export type TagMatch = { closing: boolean; name: string; attrs: Record<string, string>; selfClosing: boolean; length: number; source: string };

export function matchTag(src: string, at: number): TagMatch | null {
  TAG_RE.lastIndex = at;
  const m = TAG_RE.exec(src);
  if (!m) return null;
  return { closing: m[1] === '/', name: m[2].toLowerCase(), attrs: parseAttrs(m[3]), selfClosing: m[4] === '/', length: m[0].length, source: m[0] };
}

export function parseAttrs(text: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=`]+)))?/g;
  for (let m; (m = re.exec(text));) attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  return attrs;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const ENTITY_RE = /&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/y;
function entityAt(src: string, at: number): { text: string; length: number } | null {
  ENTITY_RE.lastIndex = at;
  const m = ENTITY_RE.exec(src);
  if (!m) return null;
  const body = m[1];
  let text: string | undefined;
  if (body[0] === '#') {
    const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    text = code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  } else text = NAMED[body];
  return text === undefined ? null : { text, length: m[0].length };
}
export function decodeEntities(text: string): string {
  let out = '';
  for (let i = 0; i < text.length;) {
    const e = text[i] === '&' ? entityAt(text, i) : null;
    if (e) { out += e.text; i += e.length; } else out += text[i++];
  }
  return out;
}

const PUNCT = /[!-/:-@[-`{-~]/;
const isWs = (c: string | undefined) => c === undefined || /\s/u.test(c);
const isPunct = (c: string | undefined) => c !== undefined && /[\p{P}\p{S}]/u.test(c);

type Delim = { k: 'delim'; ch: string; len: number; orig: number; open: boolean; close: boolean };
type Item =
  | { k: 'text'; text: string }
  | { k: 'node'; type: string; attrs: Record<string, unknown> }
  | { k: 'group'; marks: Mark[]; items: Item[] }
  | Delim;

class InlineParser {
  constructor(readonly schema: Schema, readonly links: LinkDefinitions | null = null) {}

  mark(name: string, attrs?: Record<string, unknown>): Mark {
    return this.schema.marks[name].create(attrs);
  }

  /** Index of the `</name>` that closes an element opened before `from`, counting nesting. */
  findClose(src: string, from: number, to: number, name: string): { start: number; end: number } | null {
    if (name === 'code') { // code content is literal: no escapes, no nesting
      const q = src.indexOf('</code>', from);
      return q >= 0 && q + 7 <= to ? { start: q, end: q + 7 } : null;
    }
    let depth = 1;
    for (let p = from; p < to;) {
      const c = src[p];
      if (c === '\\') { p += 2; continue; }
      if (c === '`') {
        const n = runLength(src, p, '`');
        const q = findBacktickClose(src, p + n, to, n);
        p = q >= 0 ? q + n : p + n; continue;
      }
      if (c !== '<') { p++; continue; }
      if (src.startsWith('<code>', p)) {
        const q = src.indexOf('</code>', p + 6);
        if (q >= 0 && q + 7 <= to) { p = q + 7; continue; }
      }
      const tag = matchTag(src, p);
      if (tag && tag.name === name && p + tag.length <= to) {
        if (tag.closing) { if (--depth === 0) return { start: p, end: p + tag.length }; }
        else if (!tag.selfClosing) depth++;
      }
      p += tag ? tag.length : 1;
    }
    return null;
  }

  /** `](dest "title")` part of a link starting at `at` (which points at "("). `title` = the text after dest, as written. */
  linkDest(src: string, at: number, to: number): { href: string; title: string | null; end: number } | null {
    if (src[at] !== '(') return null;
    let p = at + 1;
    while (p < to && (src[p] === ' ' || src[p] === '\t')) p++;
    let href = '';
    if (src[p] === '<') {
      p++;
      while (p < to && src[p] !== '>' && src[p] !== '\n') {
        if (src[p] === '\\' && p + 1 < to && PUNCT.test(src[p + 1])) { href += src[p + 1]; p += 2; } else href += src[p++];
      }
      if (src[p] !== '>') return null;
      p++;
    } else {
      let depth = 0;
      while (p < to && !/\s/.test(src[p])) {
        const c = src[p];
        if (c === '\\' && p + 1 < to && PUNCT.test(src[p + 1])) { href += src[p + 1]; p += 2; continue; }
        if (c === '(') depth++;
        else if (c === ')') { if (depth === 0) break; depth--; }
        href += c; p++;
      }
    }
    const destEnd = p;
    while (p < to && (src[p] === ' ' || src[p] === '\t')) p++;
    // Notion has no link titles: the title is kept as written so a save gives it back.
    const title = TITLE_AT.exec(src.slice(p, to));
    if (title) { p += title[0].length; while (p < to && (src[p] === ' ' || src[p] === '\t')) p++; }
    return src[p] === ')' ? { href, title: title ? src.slice(destEnd, p) : null, end: p + 1 } : null;
  }

  /** `[글][이름]`, `[이름][]` or `[이름]` whose label has a definition in the document. CommonMark 6.3 */
  reference(src: string, p: number, close: number, to: number): { href: string; ref: LinkRef; end: number } | null {
    if (!this.links?.size) return null;
    const text = src.slice(p + 1, close);
    if (src[close + 1] === '[') {
      const end = labelEnd(src, close + 1, to);
      if (end >= 0) { // a following label decides; no shortcut fallback
        const label = src.slice(close + 2, end) || text;
        const href = validLabel(label) ? this.links.get(labelKey(label)) : undefined;
        return href === undefined ? null : { href, ref: { label, form: end > close + 2 ? 'full' : 'collapsed' }, end: end + 1 };
      }
    }
    const href = validLabel(text) ? this.links.get(labelKey(text)) : undefined;
    return href === undefined ? null : { href, ref: { label: text, form: 'shortcut' }, end: close + 1 };
  }

  /** Matching "]" for a "[" at `at`, skipping escapes and code spans. */
  closeBracket(src: string, at: number, to: number): number {
    let depth = 0;
    for (let p = at; p < to; p++) {
      const c = src[p];
      if (c === '\\') { p++; continue; }
      if (c === '<' && src.startsWith('<code>', p)) { const q = src.indexOf('</code>', p + 6); if (q >= 0 && q < to) { p = q + 6; continue; } }
      if (c === '`') { const n = runLength(src, p, '`'); const q = findBacktickClose(src, p + n, to, n); if (q >= 0) p = q + n - 1; else p += n - 1; continue; }
      if (c === '\n') return -1;
      if (c === '[') depth++;
      else if (c === ']' && --depth === 0) return p;
    }
    return -1;
  }

  scan(src: string, from: number, to: number): Item[] {
    const items: Item[] = [];
    const text = (t: string) => {
      const last = items[items.length - 1];
      if (last && last.k === 'text') last.text += t; else if (t) items.push({ k: 'text', text: t });
    };
    const node = (type: string, attrs: Record<string, unknown> = {}) => items.push({ k: 'node', type, attrs });
    const raw = (source: string) => node('raw_inline', { source });
    let p = from;
    while (p < to) {
      const c = src[p];
      if (c === '\\') {
        const next = src[p + 1];
        if (p + 1 < to && next === '\n') { node('hard_break'); p += 2; continue; } // "\" at line end. REA 부록2 §4-1
        if (p + 1 < to && PUNCT.test(next)) { text(next); p += 2; continue; }
        text('\\'); p++; continue;
      }
      if (c === '\n') { node('hard_break'); p++; continue; }
      if (c === '`') {
        const n = runLength(src, p, '`');
        const q = findBacktickClose(src, p + n, to, n);
        if (q < 0) { text('`'.repeat(n)); p += n; continue; }
        let code = src.slice(p + n, q).replace(/\n/g, ' ');
        if (code.length > 1 && code[0] === ' ' && code[code.length - 1] === ' ' && code.trim()) code = code.slice(1, -1);
        if (code) items.push({ k: 'group', marks: [this.mark('code')], items: [{ k: 'text', text: code }] });
        p = q + n; continue;
      }
      if (c === '$') {
        const eq = this.equation(src, p, to);
        if (eq) { node('equation_inline', { tex: eq.tex }); p = eq.end; continue; }
        const n = runLength(src, p, '$');
        text('$'.repeat(n)); p += n; continue;
      }
      if (c === '<') {
        const r = this.angle(src, p, to);
        if (r) { items.push(...r.items); p = r.end; continue; }
        text('<'); p++; continue;
      }
      if (c === '&') {
        const e = entityAt(src, p);
        if (e) { text(e.text); p += e.length; continue; }
        text('&'); p++; continue;
      }
      if (c === '!' && src[p + 1] === '[') {
        // Inline image, `![[파일]]` embed, `![글][이름]`: not v2 inline elements, kept as written.
        const close = this.closeBracket(src, p + 1, to);
        let end = close >= 0 ? this.linkDest(src, close + 1, to)?.end ?? -1 : -1;
        if (end < 0) end = wikiLinkEnd(src, p, to);
        if (end < 0 && close >= 0) end = this.reference(src, p + 1, close, to)?.end ?? -1;
        if (end >= 0) { raw(src.slice(p, end)); p = end; continue; }
        text('!'); p++; continue;
      }
      if (c === '[') {
        const close = this.closeBracket(src, p, to);
        const dest = close >= 0 ? this.linkDest(src, close + 1, to) : null;
        if (dest) {
          const inner = this.scan(src, p + 1, close);
          if (inner.length) items.push({ k: 'group', marks: [this.mark('link', { href: dest.href, title: dest.title })], items: inner });
          else raw(src.slice(p, dest.end));
          p = dest.end; continue;
        }
        // `[[문서]]` wiki link and `[^1]` footnote reference: atoms that keep their source.
        const atom = Math.max(wikiLinkEnd(src, p, to), footnoteRefEnd(src, p, to));
        if (atom >= 0) { raw(src.slice(p, atom)); p = atom; continue; }
        const ref = close >= 0 ? this.reference(src, p, close, to) : null;
        if (ref) {
          const inner = this.scan(src, p + 1, close);
          if (inner.length) items.push({ k: 'group', marks: [this.mark('link', { href: ref.href, ref: ref.ref })], items: inner });
          else raw(src.slice(p, ref.end));
          p = ref.end; continue;
        }
        text('['); p++; continue;
      }
      if (c === '*' || c === '_' || c === '~') {
        const n = runLength(src, p, c);
        const before = p > from ? src[p - 1] : undefined, after = p + n < to ? src[p + n] : undefined;
        const left = !isWs(after) && (!isPunct(after) || isWs(before) || isPunct(before));
        const right = !isWs(before) && (!isPunct(before) || isWs(after) || isPunct(after));
        if (c === '~' && n !== 2) { text(c.repeat(n)); p += n; continue; }
        const open = c === '_' ? left && (!right || isPunct(before)) : left;
        // Korean particles attach directly to a quoted label, e.g. **“확인”**을.
        // Only a doubled asterisk may close here. Code and escapes bypass this branch.
        const quotedKorean = c === '*' && n === 2 && /["'”’」』]/u.test(before ?? '')
          && /\p{Script=Hangul}/u.test(after ?? '');
        const close = c === '_' ? right && (!left || isPunct(after)) : right || quotedKorean;
        items.push({ k: 'delim', ch: c, len: n, orig: n, open, close });
        p += n; continue;
      }
      let q = p + 1;
      while (q < to && !'\\\n`$<&![*_~'.includes(src[q])) q++;
      text(src.slice(p, q)); p = q;
    }
    resolveEmphasis(items, this);
    return items;
  }

  /** `$tex$` (v2) or ``$`tex`$`` (v1). REA 부록2 §4-1 인라인 수식 */
  equation(src: string, p: number, to: number): { tex: string; end: number } | null {
    if (src[p + 1] === '`') {
      const q = src.indexOf('`$', p + 2);
      if (q > p + 2 && q < to && !src.slice(p + 2, q).includes('\n')) return { tex: src.slice(p + 2, q), end: q + 2 };
    }
    const first = src[p + 1];
    if (p + 1 >= to || first === '$' || isWs(first)) return null;
    for (let q = p + 1; q < to; q++) {
      const ch = src[q];
      if (ch === '\n') return null;
      if (ch === '\\') { q++; continue; }
      if (ch === '$') return isWs(src[q - 1]) ? null : { tex: src.slice(p + 1, q), end: q + 1 };
    }
    return null;
  }

  /** Everything that starts with "<": tags, autolinks, comments. */
  angle(src: string, p: number, to: number): { items: Item[]; end: number } | null {
    const auto = /^<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*)>/.exec(src.slice(p, to));
    if (auto) return { items: [{ k: 'group', marks: [this.mark('link', { href: auto[1] })], items: [{ k: 'text', text: auto[1] }] }], end: p + auto[0].length };
    if (src.startsWith('<!--', p)) {
      const q = src.indexOf('-->', p + 4);
      return q >= 0 && q + 3 <= to ? { items: [{ k: 'node', type: 'raw_inline', attrs: { source: src.slice(p, q + 3) } }], end: q + 3 } : null;
    }
    const tag = matchTag(src, p);
    if (!tag || p + tag.length > to) return null;
    const rawItem = (end: number): { items: Item[]; end: number } => ({ items: [{ k: 'node', type: 'raw_inline', attrs: { source: src.slice(p, end) } }], end });
    const afterOpen = p + tag.length;
    if (tag.closing) return rawItem(afterOpen); // stray closing tag kept verbatim
    if (tag.name === 'br') return Object.keys(tag.attrs).length ? rawItem(afterOpen) : { items: [{ k: 'node', type: 'hard_break', attrs: {} }], end: afterOpen };
    if (tag.selfClosing) return rawItem(afterOpen);
    const close = this.findClose(src, afterOpen, to, tag.name);
    if (!close) return rawItem(afterOpen);
    const keys = Object.keys(tag.attrs);
    const group = (marks: Mark[]) => ({ items: [{ k: 'group', marks, items: this.scan(src, afterOpen, close.start) } as Item], end: close.end });
    switch (tag.name) {
      case 'b': case 'strong': return keys.length ? rawItem(close.end) : group([this.mark('bold')]);
      case 'i': case 'em': return keys.length ? rawItem(close.end) : group([this.mark('italic')]);
      case 's': case 'del': case 'strike': return keys.length ? rawItem(close.end) : group([this.mark('strike')]);
      case 'u': return keys.length ? rawItem(close.end) : group([this.mark('underline')]);
      case 'code': {
        // Code content is literal; nothing inside is escaped. REA 부록2 §5-2
        if (keys.length) return rawItem(close.end);
        const code = src.slice(afterOpen, close.start);
        return { items: code ? [{ k: 'group', marks: [this.mark('code')], items: [{ k: 'text', text: code }] }] : [], end: close.end };
      }
      case 'span': {
        // <span color="..."> and v1 <span underline="true">. Other attributes (discussion-urls…) stay raw.
        if (keys.some(key => key !== 'color' && key !== 'underline')) return rawItem(close.end);
        const marks: Mark[] = [];
        const color = normalizeColor(tag.attrs.color);
        if (color) marks.push(this.mark('color', { value: color }));
        if (tag.attrs.underline === 'true') marks.push(this.mark('underline'));
        return group(marks);
      }
      case 'a': return tag.attrs.href !== undefined ? group([this.mark('link', { href: tag.attrs.href })]) : rawItem(close.end);
      default: return rawItem(close.end); // mentions, dates, other HTML
    }
  }
}

/** `]` that closes a link label starting with "[" at `at` (no "[" or line break inside), or -1. */
function labelEnd(src: string, at: number, to: number): number {
  for (let q = at + 1; q < to && q - at <= 1000; q++) {
    const ch = src[q];
    if (ch === '\\') { q++; continue; }
    if (ch === '[' || ch === '\n') return -1;
    if (ch === ']') return q;
  }
  return -1;
}

function runLength(src: string, p: number, ch: string): number {
  let n = 0;
  while (src[p + n] === ch) n++;
  return n;
}
function findBacktickClose(src: string, from: number, to: number, n: number): number {
  for (let q = src.indexOf('`', from); q >= 0 && q < to; q = src.indexOf('`', q + 1)) {
    const len = runLength(src, q, '`');
    if (len === n && q + n <= to) return q;
    q += len - 1;
  }
  return -1;
}

/** CommonMark-style delimiter pairing for *, _ and ~~. */
function resolveEmphasis(items: Item[], parser: InlineParser) {
  for (let i = 0; i < items.length; i++) {
    const closer = items[i];
    if (closer.k !== 'delim' || !closer.close || closer.len === 0) continue;
    let o = -1;
    for (let j = i - 1; j >= 0; j--) {
      const d = items[j];
      if (d.k !== 'delim' || d.ch !== closer.ch || !d.open || d.len === 0) continue;
      if (closer.ch !== '~' && (d.close || closer.open) && (d.orig + closer.orig) % 3 === 0 && !(d.orig % 3 === 0 && closer.orig % 3 === 0)) continue;
      o = j; break;
    }
    if (o < 0) continue;
    const opener = items[o] as Delim;
    const use = closer.ch === '~' ? 2 : opener.len >= 2 && closer.len >= 2 ? 2 : 1;
    const name = closer.ch === '~' ? 'strike' : use === 2 ? 'bold' : 'italic';
    opener.len -= use; closer.len -= use;
    const group: Item = { k: 'group', marks: [parser.mark(name)], items: items.slice(o + 1, i) };
    items.splice(o + 1, i - o - 1, group);
    let g = o + 1;
    if (opener.len === 0) { items.splice(o, 1); g--; }
    if (closer.len === 0) { items.splice(g + 1, 1); i = g; } else i = g; // loop ++ re-visits the closer
  }
}

function flatten(items: Item[], marks: readonly Mark[], schema: Schema, out: PMNode[]) {
  for (const item of items) {
    if (item.k === 'text') { if (item.text) out.push(schema.text(item.text, marks)); }
    else if (item.k === 'delim') { if (item.len) out.push(schema.text(item.ch.repeat(item.len), marks)); }
    else if (item.k === 'node') out.push(schema.nodes[item.type].create(item.attrs, null, marks));
    else {
      let next = marks;
      for (const mark of item.marks) next = mark.addToSet(next);
      flatten(item.items, next, schema, out);
    }
  }
}

/**
 * Parse Notion inline Markdown into inline nodes. A newline is a hard break (one block per blank-line-separated chunk).
 * `links` = the document's link definitions; without them `[글][이름]` is plain text (CommonMark).
 */
export function parseInline(source: string, schema: Schema = notionSchema, links: LinkDefinitions | null = null): PMNode[] {
  const parser = new InlineParser(schema, links);
  const out: PMNode[] = [];
  flatten(parser.scan(source, 0, source.length), [], schema, out);
  return out;
}

/** 'block': text starts a line (escape `#`, `>`, `-`, `1.` there); 'inline': text follows a marker such as `# ` or `- `; 'cell': pipe-table cell. */
export type InlineContext = 'block' | 'inline' | 'cell';

/** Escape plain text. v2 escapes `<` (not `>`), `_`, `[`, `]`, `$`. REA 부록2 §5-2, O1, CL_REA_6C I5 */
export function escapeText(text: string): string {
  return text
    .replace(/[\\*_`$[\]<]/g, '\\$&')
    .replace(/~{2,}/g, run => run.replace(/~/g, '\\~'))
    .replace(/&(?=#?[a-zA-Z0-9]+;)/g, '\\&')
    .replace(/\{(?=color=)/g, '\\{'); // v1 `{color="…"}` suffix is read on input
}

/** Escape what would turn a line start into block syntax: `\#`, `\>`, `\-`, `1\.`. REA 추가측정 KX24 저장 표기 */
export function escapeLineStart(line: string): string {
  if (/^#{1,6}(?:[ \t]|$)/.test(line) || line[0] === '>' || /^[-+](?:[ \t]|$|-)/.test(line)) return '\\' + line;
  const m = /^(\d{1,9})([.)])(?=[ \t]|$)/.exec(line);
  return m ? m[1] + '\\' + line.slice(m[1].length) : line;
}

function linkDestination(href: string): string {
  return /[\s()<>]/.test(href) ? `<${href.replace(/[<>\\]/g, '\\$&')}>` : href;
}

function openMark(mark: Mark): string {
  switch (mark.type.name) {
    case 'link': return '[';
    case 'color': return `<span color="${escapeAttr(mark.attrs.value)}">`;
    case 'bold': return '<b>';
    case 'italic': return '<i>';
    case 'underline': return '<u>';
    case 'strike': return '<s>';
    default: return '';
  }
}
function closeMark(mark: Mark): string {
  switch (mark.type.name) {
    case 'link': return `](${linkDestination(mark.attrs.href)}${mark.attrs.title ?? ''})`;
    case 'color': return '</span>';
    case 'bold': return '</b>';
    case 'italic': return '</i>';
    case 'underline': return '</u>';
    case 'strike': return '</s>';
    default: return '';
  }
}

export function escapeAttr(value: string): string {
  return String(value).replace(/&(?=#?[a-zA-Z0-9]+;)/g, '&amp;').replace(/"/g, '&quot;');
}

function codeSpan(text: string): string {
  if (!text.includes('</code>')) return `<code>${text}</code>`;
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(longest + 1);
  const pad = /^[ `]|[ `]$/.test(text) ? ' ' : '';
  return fence + pad + text + pad + fence;
}

/** Serialize inline content (a block's content) to v2 Markdown. Marks nest link > color > b/i/u/s > code. */
export function serializeInline(content: Fragment | readonly PMNode[], context: InlineContext = 'block'): string {
  const nodes: PMNode[] = [];
  if (content instanceof Fragment) content.forEach(node => nodes.push(node)); else nodes.push(...content);
  let out = '';
  const stack: Mark[] = [], starts: number[] = [];
  let shortcut: { at: number; label: string } | null = null;
  const put = (text: string) => {
    if (!text) return;
    // "[이름]" followed by "(" or "[" would read as another link: write its label. CommonMark 6.3
    if (shortcut && shortcut.at === out.length && (text[0] === '(' || text[0] === '[')) out += `[${shortcut.label}]`;
    shortcut = null;
    out += text;
  };
  const close = () => {
    const mark = stack.pop()!, start = starts.pop()!;
    const ref = mark.type.name === 'link' ? mark.attrs.ref as LinkRef | null : null;
    if (!ref) { put(closeMark(mark)); return; }
    // Reference link: the collapsed/shortcut form only while the text still is the label, else `[글][이름]`.
    const same = ref.form !== 'full' && labelKey(out.slice(start)) === labelKey(ref.label);
    put(!same ? `][${ref.label}]` : ref.form === 'collapsed' ? '][]' : ']');
    if (same && ref.form === 'shortcut') shortcut = { at: out.length, label: ref.label };
  };
  const emit = (marks: readonly Mark[], body: string) => {
    let keep = 0;
    while (keep < stack.length && keep < marks.length && stack[keep].eq(marks[keep])) keep++;
    while (stack.length > keep) close();
    for (let i = keep; i < marks.length; i++) {
      if (marks[i].type.name === 'link' && out.endsWith('!')) out = out.slice(0, -1) + '\\!'; // "![" would read as an image
      put(openMark(marks[i])); stack.push(marks[i]); starts.push(out.length);
    }
    put(body);
  };
  for (const node of nodes) {
    const outer = node.marks.filter(mark => mark.type.name !== 'code');
    if (node.isText) {
      const isCode = node.marks.some(mark => mark.type.name === 'code');
      node.text!.split('\n').forEach((part, index) => {
        if (index) emit(outer, '<br />');
        if (part) emit(outer, isCode ? codeSpan(part) : escapeText(part));
      });
    } else if (node.type.name === 'hard_break') emit(outer, '<br />');
    else if (node.type.name === 'equation_inline') emit(outer, `$${node.attrs.tex}$`);
    else if (node.type.name === 'raw_inline') emit(outer, node.attrs.source);
    else emit(outer, escapeText(node.textContent));
  }
  while (stack.length) close();
  return context === 'cell' ? out.replace(/\|/g, '\\|') : context === 'block' ? escapeLineStart(out) : out;
}
