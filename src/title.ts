import { isWindows } from './platform';

const EXTENSION = /\.(md|markdown)$/i;

/** Page title shown above the document like a Notion page title: the file name without its extension. */
export function pageTitle(name: string): string {
  return name.replace(EXTENSION, '') || name;
}

/** File name for a title edited in the page (#124). The extension stays; an emptied title keeps the name. */
export function renamedFile(name: string, text: string): { name: string } | { error: string } {
  const title = text.normalize('NFC').replace(/\s*[\r\n]+\s*/g, ' ').trim().replace(EXTENSION, '').trim();
  if (!title || title === pageTitle(name).normalize('NFC')) return { name };
  if (title.startsWith('.')) return { error: '제목은 마침표(.)로 시작할 수 없습니다. 파일이 숨겨집니다.' };
  const [taken, shown] = isWindows() ? [/[\\/:*?"<>|]/, '\\ / : * ? " < > |'] : [/[/:]/, '/ :'];
  if (taken.test(title)) return { error: `제목에 ${shown} 글자는 쓸 수 없습니다. 제목이 파일 이름이 됩니다.` };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(title)) return { error: '제목에 보이지 않는 제어 문자가 있습니다. 지운 뒤 다시 입력해 주세요.' };
  if (isWindows() && /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(title)) return { error: `‘${title}’은(는) Windows가 쓰는 이름입니다. 다른 제목을 입력해 주세요.` };
  return { name: title + (EXTENSION.exec(name)?.[0] ?? '.md') };
}
