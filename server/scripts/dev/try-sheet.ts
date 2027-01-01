import { sheetTwoColumns, sheetSequential } from '../../tests/fixtures/sheets.js';
import { pdfLines } from '../../src/lib/pdftext.js';
import { parseSheet } from '../../src/lib/matchsheet.js';
import fs from 'node:fs';
for (const [n, f] of [['A', sheetTwoColumns], ['B', sheetSequential]] as const) {
  const buf = await f('FC Démonstration');
  fs.writeFileSync(`/tmp/claude-0/-home-claude/7bb403d6-c726-5ce5-a6a4-4d2c3982783b/scratchpad/feuille-${n}.pdf`, buf);
  const t = await pdfLines(buf);
  if (process.argv.includes('--lines')) console.log(t.lines.map((l) => l.text).join('\n'));
  const s = parseSheet(t.lines, t.pageWidth);
  console.log('=== ' + n, JSON.stringify({ ...s, home: { name: s.home.name, n: s.home.players.length, starters: s.home.players.filter((p) => p.starter).length, first: s.home.players[0], last: s.home.players.at(-1) }, away: { name: s.away.name, n: s.away.players.length, starters: s.away.players.filter(p=>p.starter).length } }, null, 1));
}
