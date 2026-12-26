/* CSV text, for data files of scenarios and for table imports. */

const DELIMITERS = [',', ';', '\t', '|'];

/** Picks the delimiter occurring most consistently outside quotes in the first lines. */
export function detectDelimiter(text: string): string {
  const lines = text.slice(0, 64 * 1024).split(/\r?\n/).filter((line) => line.trim()).slice(0, 20);
  let best = ',';
  let bestScore = 0;

  for (const value of DELIMITERS) {
    const counts = lines.map((line) => {
      let count = 0;
      let quoted = false;
      for (const char of line) {
        if (char === '"') quoted = !quoted;
        else if (char === value && !quoted) count++;
      }
      return count;
    });
    if (counts.length === 0 || counts[0] === 0) continue;
    const consistent = counts.filter((count) => count === counts[0]).length;
    const score = consistent * 1000 + counts[0];
    if (score > bestScore) {
      best = value;
      bestScore = score;
    }
  }
  return best;
}

/** RFC 4180 CSV: quoted fields, "" escapes, line breaks inside fields. */
export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const length = text.length;

  while (i < length) {
    const char = text[i];

    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += char;
      i++;
      continue;
    }

    if (char === '"' && field === '') {
      quoted = true;
      i++;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
      i++;
    } else if (char === '\r' || char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += char === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      field += char;
      i++;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Completely empty rows (e.g. at the end of the file) are skipped.
  return rows.filter((cells) => cells.length > 1 || cells[0] !== '');
}
