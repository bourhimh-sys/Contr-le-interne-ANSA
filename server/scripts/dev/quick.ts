import { truth, sheetTable } from '../../tests/fixtures/sheets2.js';
import { extractFromPdf } from '../../src/lib/sheet-pipeline.js';
import { readPdf, pageLines } from '../../src/lib/doctext.js';
const t = truth();
const opts: any = JSON.parse(process.argv[2] ?? '{}');
const pdf = new Uint8Array(await sheetTable(t, opts));
if (process.argv[3] === 'lines') { const d = await readPdf(pdf); for (const l of pageLines(d.pages[0])) console.log(Math.round(l.top), l.cells.map((c) => `[${Math.round(c.x0)}]${c.text}`).join(' ')); }
const { sheet } = await extractFromPdf(pdf);
const V = (x: any) => (x && typeof x === 'object' && 'value' in x ? x.value : x);
for (const sd of ['home', 'away'] as const) console.log(sd, sheet[sd].players.map((p) => `${V(p.number)}:${V(p.name)}${V(p.starter) ? '' : '(R)'}`).join(' | '));
console.log(sheet.warnings);
