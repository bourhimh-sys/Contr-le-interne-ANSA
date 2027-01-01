import '../../src/lib/platform-node.js';
import { shutdownOcr } from '../../src/lib/platform-node.js';
import { truth, sheetTable, scanned } from '../../tests/fixtures/sheets2.js';
import { readPdf } from '../../src/lib/doctext.js';
const d = await readPdf(new Uint8Array(await scanned(await sheetTable(truth()), { rotate: 90 })), { onProgress: (s) => console.log(s) });
console.log(d.pages.map((p) => [p.rotation, p.confidence, p.items.length, p.warnings]));
await shutdownOcr();
