import fs from 'node:fs';
import '../../src/lib/platform-node.js';
import { shutdownOcr } from '../../src/lib/platform-node.js';
import { readPdf } from '../../src/lib/doctext.js';
(globalThis as any).__ocrDebug = (c: any) => fs.writeFileSync(process.argv[3], c.toBuffer('image/png'));
await readPdf(new Uint8Array(fs.readFileSync(process.argv[2])), { forceOcr: true });
await shutdownOcr();
