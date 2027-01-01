import fs from 'node:fs';
import { pdfLines } from '../../src/lib/pdftext.js';
const t = await pdfLines(new Uint8Array(fs.readFileSync(process.argv[2])));
console.log(t.lines.slice(0, Number(process.argv[3] ?? 60)).map((l) => `${l.y.toFixed(0).padStart(4)} | ${l.items.map((i) => `[${i.x.toFixed(0)}]${i.s}`).join(' ')}`).join('\n'));
