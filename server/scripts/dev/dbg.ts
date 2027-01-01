import { sheetSequential } from '../../tests/fixtures/sheets.js';
import { readPdf, pageLines } from '../../src/lib/doctext.js';
const d = await readPdf(new Uint8Array(await sheetSequential('FC Démonstration (données fictives)')));
for (const l of pageLines(d.pages[0])) console.log(Math.round(l.top), JSON.stringify(l.cells.map((c) => c.text)));
