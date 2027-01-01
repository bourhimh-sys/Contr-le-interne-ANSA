import { sheetTwoColumns, sheetSequential } from '../../tests/fixtures/sheets.js';
import { extractFromPdf } from '../../src/lib/sheet-pipeline.js';
const V = (x: any) => (x && typeof x === 'object' && 'value' in x ? x.value : x);
for (const f of [sheetTwoColumns, sheetSequential]) {
  const { sheet } = await extractFromPdf(new Uint8Array(await f('FC Démonstration (données fictives)')));
  console.log('---', f.name, sheet.layout, V(sheet.date), V(sheet.competition), V(sheet.round), V(sheet.venue), JSON.stringify(V(sheet.score)), JSON.stringify(V(sheet.halftime)), V(sheet.home.name), '|', V(sheet.away.name));
  for (const sd of ['home', 'away'] as const) console.log(sd, sheet[sd].players.map((p) => `${V(p.number)}:${V(p.name)}${V(p.starter) ? '' : '(R)'}${V(p.license) ? '#' : ''}`).join(' | '));
  for (const e of sheet.events) console.log('  ', V(e.minute), V(e.side), V(e.type), V(e.number), V(e.name), V(e.numberIn), e.flags.join(','));
  console.log(sheet.warnings);
}
