import fs from 'node:fs';
import '../../src/lib/platform-node.js';
import { readPdf, pageLines } from '../../src/lib/doctext.js';
const d = await readPdf(new Uint8Array(fs.readFileSync(process.argv[2])), { forceOcr: process.argv[3] === 'ocr' });
for (const p of d.pages) { console.log('=== page', p.page, p.width, p.height); for (const l of pageLines(p)) console.log(Math.round(l.top), l.cells.map((c) => `[${Math.round(c.x0)}-${Math.round(c.x1)}]${c.text}`).join(' ')); }
import('../../src/lib/platform-node.js').then(m=>m.shutdownOcr());
