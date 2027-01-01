import '../../src/lib/platform-node.js';
import { shutdownOcr } from '../../src/lib/platform-node.js';
import { truth, sheetTable, scanned } from '../../tests/fixtures/sheets2.js';
import { readPdf, pageLines } from '../../src/lib/doctext.js';
const o = JSON.parse(process.argv[2] ?? '{"skew":0.6}');
const d = await readPdf(new Uint8Array(await scanned(await sheetTable(truth('FC Test Feuilles')), o)));
for (const l of pageLines(d.pages[0])) if (l.top > 400) console.log(Math.round(l.top), l.cells.map((c) => `[${Math.round(c.x0)}-${Math.round(c.x1)}]${c.text}`).join(' '));
await shutdownOcr();
