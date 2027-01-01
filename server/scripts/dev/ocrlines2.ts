import fs from 'node:fs';
import '../../src/lib/platform-node.js';
import { shutdownOcr } from '../../src/lib/platform-node.js';
import { readPdf, pageLines } from '../../src/lib/doctext.js';
const d = await readPdf(new Uint8Array(fs.readFileSync(process.argv[2])));
const p = d.pages[Number(process.argv[3]) - 1];
for (const l of pageLines(p)) if (l.top >= Number(process.argv[4]) && l.top <= Number(process.argv[5])) console.log(Math.round(l.top), l.words.map((w) => `[${Math.round(w.x0)}-${Math.round(w.x1)}]${w.text}`).join(' '));
await shutdownOcr();
