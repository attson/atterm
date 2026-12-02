export interface FileLocation {
  path: string;
  line?: number;
  column?: number;
}

export interface FileNavigation extends Required<Pick<FileLocation, "line">> {
  requestId: number;
  path: string;
  column?: number;
}

const LINE_COLUMN_SUFFIX_RE = /^(.*):([1-9]\d*):([1-9]\d*)$/;
const LINE_SUFFIX_RE = /^(.*):([1-9]\d*)$/;

export function parseFileLocation(text: string): FileLocation {
  const match = LINE_COLUMN_SUFFIX_RE.exec(text) ?? LINE_SUFFIX_RE.exec(text);
  if (!match || !match[1]) return { path: text };

  const line = Number(match[2]);
  const column = match[3] === undefined ? undefined : Number(match[3]);
  if (!Number.isSafeInteger(line) || (column !== undefined && !Number.isSafeInteger(column))) {
    return { path: text };
  }

  return column === undefined
    ? { path: match[1], line }
    : { path: match[1], line, column };
}
