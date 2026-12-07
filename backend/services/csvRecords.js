'use strict';

// CSV record numbers include the header and remain stable with quoted newlines.
function* records(text, fail) {
  let cells = [], value = '', state = 'start', row = 1;
  const finish = () => { cells.push(value); value = ''; state = 'start'; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (state === 'quoted') {
      if (ch === '"') {
        if (text[i + 1] === '"') { value += '"'; i++; } else state = 'closed';
      } else value += ch;
      continue;
    }
    if (ch === ',' || ch === '\r' || ch === '\n') {
      finish();
      if (ch !== ',') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        yield { row: row++, cells }; cells = [];
      }
      continue;
    }
    if (state === 'closed') fail('malformed_csv', `Unexpected text after a closing quote in record ${row}.`);
    if (ch === '"') {
      if (state !== 'start') fail('malformed_csv', `Unexpected quote in record ${row}.`);
      state = 'quoted';
    } else { value += ch; state = 'plain'; }
  }
  if (state === 'quoted') fail('malformed_csv', `Unterminated quoted field in record ${row}.`);
  if (cells.length || value.length || state !== 'start') { finish(); yield { row, cells }; }
}

module.exports = { records };
