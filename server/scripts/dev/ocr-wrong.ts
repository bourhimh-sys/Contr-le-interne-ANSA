import '../../src/lib/platform-node.js';
import { shutdownOcr } from '../../src/lib/platform-node.js';
import { truth, sheetTable, scanned } from '../../tests/fixtures/sheets2.js';
import { extractFromPdf } from '../../src/lib/sheet-pipeline.js';
const V = (x: any) => (x && typeof x === 'object' && 'value' in x ? x.value : x);
const t = truth('FC Test Feuilles'); const base = await sheetTable(t);
for (const [o, seed] of [[{ skew: 0.6 }, 2], [{ blur: 0.6, dpi: 120 }, 1], [{ blur: 0.6, dpi: 120 }, 5]] as const) {
  const { sheet } = await extractFromPdf(new Uint8Array(await scanned(base, { ...o, seed })));
  console.log('===', JSON.stringify(o), seed);
  for (const e of sheet.events) {
    const ok = t.events.some((x) => x.min === V(e.minute) && x.side === V(e.side) && x.type === V(e.type) && x.n === V(e.number) && (x.nIn ?? null) === V(e.numberIn));
    if (!ok) console.log('  FAUX', V(e.minute), V(e.side), V(e.type), V(e.number), V(e.numberIn), e.flags, Math.min(...[e.minute, e.number, e.type].map((f: any) => f.prov?.confidence ?? 1)), '|', e.minute.prov?.source);
  }
}
await shutdownOcr();
