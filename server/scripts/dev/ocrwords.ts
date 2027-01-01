import fs from 'node:fs';
import '../../src/lib/platform-node.js';
import { shutdownOcr } from '../../src/lib/platform-node.js';
import { readPdf } from '../../src/lib/doctext.js';
const d = await readPdf(new Uint8Array(fs.readFileSync(process.argv[2])), { forceOcr: true });
const p = d.pages[0]; console.log('items', p.items.length, 'conf', p.confidence, p.rotation);
for (const it of p.items.filter((i) => i.top > 290 && i.top < 360)) console.log(Math.round(it.top), Math.round(it.x), Math.round(it.h), it.s, it.conf);
await shutdownOcr();
