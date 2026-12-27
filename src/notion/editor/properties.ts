// Top-of-file frontmatter shown as a property table (Obsidian "속성" panel). Read-only: the file keeps the YAML as written.

export type PropertyValue = { kind: 'text'; text: string } | { kind: 'list'; items: string[] } | { kind: 'raw'; text: string };
export type Property = { key: string; value: PropertyValue };

const KEY = /^([^\s:#][^:]*?)[ \t]*:(?:[ \t]+(.*))?[ \t]*$/;

/** `"a"` / `'a'` → a; a trailing ` # comment` on a plain value is dropped. */
function scalar(text: string): string {
  const t = text.trim();
  if (t.length >= 2 && t[0] === '"' && t.endsWith('"')) return t.slice(1, -1).replace(/\\"/g, '"');
  if (t.length >= 2 && t[0] === "'" && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  return t.replace(/[ \t]+#.*$/, '');
}

/** `[a, "b"]` → ['a', 'b']; null when the text is not a one-line flow list. */
function flowList(text: string): string[] | null {
  const t = text.trim();
  if (!t.startsWith('[') || !t.endsWith(']')) return null;
  const inner = t.slice(1, -1).trim();
  return inner ? inner.split(',').map(scalar).filter(Boolean) : [];
}

/** Frontmatter source (with its `---` lines) → properties, or null when it has no top-level keys. */
export function parseFrontmatter(source: string): Property[] | null {
  const lines = source.split('\n');
  const body = lines.slice(1, lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line)));
  const out: Property[] = [];
  for (let i = 0; i < body.length; i++) {
    const match = KEY.exec(body[i]);
    if (!match || /^\s/.test(body[i])) continue;
    const key = match[1].trim(), rest = (match[2] ?? '').trim();
    const nested: string[] = [];
    while (i + 1 < body.length && (/^\s/.test(body[i + 1]) || !body[i + 1].trim())) nested.push(body[++i]);
    while (nested.length && !nested[nested.length - 1].trim()) nested.pop();
    if (rest && rest !== '|' && rest !== '>' && !/^[|>][+-]?$/.test(rest)) {
      const list = flowList(rest);
      out.push({ key, value: list ? { kind: 'list', items: list } : { kind: 'text', text: scalar(rest) } });
    } else if (!nested.length) {
      out.push({ key, value: { kind: 'text', text: '' } });
    } else if (nested.every(line => /^\s*- /.test(line) || /^\s*-$/.test(line))) {
      out.push({ key, value: { kind: 'list', items: nested.map(line => scalar(line.replace(/^\s*-\s?/, ''))) } });
    } else if (/^[|>]/.test(rest)) {
      const indent = Math.min(...nested.filter(line => line.trim()).map(line => line.length - line.trimStart().length));
      out.push({ key, value: { kind: 'text', text: nested.map(line => line.slice(indent)).join(rest[0] === '>' ? ' ' : '\n').trim() } });
    } else {
      const indent = Math.min(...nested.filter(line => line.trim()).map(line => line.length - line.trimStart().length));
      out.push({ key, value: { kind: 'raw', text: nested.map(line => line.slice(indent)).join('\n') } });
    }
  }
  return out.length ? out : null;
}

/**
 * Display order: keys people filter and sort documents by come first (what / state / who / where / when),
 * then every other key in file order. The file keeps its own order.
 */
const PRIORITY = [
  'title', 'type', 'status', 'summary', 'tags', 'created', 'updated', 'version', 'purpose',
  'owner', 'responsible', 'decision_maker', 'owning_space', 'owning_team',
  'author', 'model', 'verification_status', 'verified_by', 'confidence',
  'sensitivity', 'personal_data', 'catalog',
  'project_id', 'id', 'audience',
];
export function orderProperties(properties: Property[]): Property[] {
  const rank = (key: string) => { const i = PRIORITY.indexOf(key.toLowerCase()); return i < 0 ? PRIORITY.length : i; };
  return properties.map((property, index) => ({ property, index }))
    .sort((a, b) => rank(a.property.key) - rank(b.property.key) || a.index - b.index)
    .map(({ property }) => property);
}

const OPEN_KEY = 'visionhub-markdown.properties-open';

/** Last open/closed choice, shared by all documents (default: open). */
export function propertiesOpen(): boolean {
  try { return localStorage.getItem(OPEN_KEY) !== 'false'; } catch { return true; }
}
export function setPropertiesOpen(open: boolean) {
  try { localStorage.setItem(OPEN_KEY, String(open)); } catch { /* storage blocked: the panel still toggles */ }
}

/** Plain YAML text that would not be read back as the same string. */
const NEEDS_QUOTES = /^[\s\-?:,[\]{}#&*!|>'"%@`]|: |:$| #|^(?:true|false|yes|no|on|off|null|~)$|^[\d.+]*\d[\d.,:_+eTZ\s-]*$|^0[xo]/i;

/** The frontmatter with `title` changed from `from` to `to`, quoted as before; null when its title is anything else. */
export function replaceTitle(source: string, from: string, to: string): string | null {
  const lines = source.split('\n');
  const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
  const at = lines.findIndex((line, i) => i > 0 && i < end && /^title[ \t]*:/i.test(line));
  const [, key, value, rest] = /^(title[ \t]*:[ \t]+)("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#].*?)([ \t]*(?:[ \t]#.*)?)$/i.exec(lines[at] ?? '') ?? [];
  if (!value || scalar(value).normalize('NFC') !== from.normalize('NFC')) return null;
  const quoted = value[0] === "'" ? `'${to.replace(/'/g, "''")}'`
    : value[0] === '"' || NEEDS_QUOTES.test(to) ? `"${to.replace(/[\\"]/g, '\\$&')}"` : to;
  lines[at] = key + quoted + rest;
  return lines.join('\n');
}
