// Delimited text: a small parser and writer that follow RFC 4180 where it matters (text qualifiers, doubled qualifiers,
// embedded line breaks) and are lenient the way a spreadsheet is (BOM, LF / CRLF / CR, a missing last line break).
// No DOM and no I/O, so tests drive it directly.

export interface DelimitedFormat {
  /** One character: "," ";" "\t" "|" ... */
  delimiter: string;
  /** One character ('"' or "'"), or '' for none. */
  qualifier: string;
}

export const CSV_FORMAT: DelimitedFormat = { delimiter: ',', qualifier: '"' };

/** The text without a leading byte order mark. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Splits `text` into rows of cells. A qualified cell may hold the delimiter, line breaks and the qualifier doubled.
 * A trailing line break does not make an empty row; a blank line in the middle gives a row with one empty cell.
 */
export function parseDelimited(text: string, fmt: DelimitedFormat = CSV_FORMAT): string[][] {
  const { delimiter: d, qualifier: q } = fmt;
  const s = stripBom(text);
  const n = s.length;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let i = 0;
  let inRow = false;   // a cell has been started on the current row
  while (i < n) {
    const c = s[i];
    if (q && c === q && cell === '') {
      i = readQualified();
      continue;
    }
    if (c === d) {
      row.push(cell); cell = ''; inRow = true; i++;
      continue;
    }
    if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      i++;
      row.push(cell); rows.push(row);
      row = []; cell = ''; inRow = false;
      continue;
    }
    cell += c;
    inRow = true;
    i++;
  }
  if (inRow || cell !== '') { row.push(cell); rows.push(row); }
  return rows;

  /** At an opening qualifier: appends the cell's text, returns the index after the closing qualifier and anything glued to it. */
  function readQualified(): number {
    let j = i + 1;
    for (; j < n; j++) {
      if (s[j] === q) {
        if (s[j + 1] === q) { cell += q; j++; } else { j++; break; }
      } else cell += s[j];
    }
    // text between the closing qualifier and the next delimiter is kept as typed
    while (j < n && s[j] !== d && s[j] !== '\n' && s[j] !== '\r') cell += s[j++];
    inRow = true;
    return j;
  }
}

/** Guesses the delimiter of `text` from its first lines: the one of , ; tab | that splits them into the same, largest number of cells. */
export function sniffDelimiter(text: string, qualifier = '"'): string {
  const sample = stripBom(text).slice(0, 20000);
  let best = ',';
  let bestScore = 0;
  for (const d of [',', '\t', ';', '|']) {
    const rows = parseDelimited(sample, { delimiter: d, qualifier }).slice(0, 10);
    if (!rows.length) continue;
    const width = rows[0].length;
    if (width < 2) continue;
    const consistent = rows.filter(r => r.length === width).length;
    const score = consistent * 100 + width;
    if (score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

export interface WriteOptions extends DelimitedFormat {
  /** Line break between rows: "\r\n" (default) or "\n". */
  newline?: string;
  /** Qualify every cell, not only those that need it. */
  always?: boolean;
}

/** One cell as text: qualified when it holds the delimiter, the qualifier or a line break (or has spaces at its ends). */
export function formatCell(text: string, o: DelimitedFormat & { always?: boolean }): string {
  const q = o.qualifier;
  if (!q) return text;
  const needs = o.always || text.includes(o.delimiter) || text.includes(q) || /[\r\n]/.test(text) || /^\s|\s$/.test(text);
  return needs ? q + text.split(q).join(q + q) + q : text;
}

/** Rows of cells as delimited text (each row ends with a line break). */
export function writeDelimited(rows: readonly (readonly string[])[], o: WriteOptions = CSV_FORMAT): string {
  const nl = o.newline ?? '\r\n';
  return rows.map(r => r.map(c => formatCell(c, o)).join(o.delimiter) + nl).join('');
}
