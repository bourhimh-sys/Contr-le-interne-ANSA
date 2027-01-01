// Mesure de la lecture OCR sur plusieurs échantillons de bruit (variabilité réelle d'un scan à l'autre)
import '../../src/lib/platform-node.js';
import { shutdownOcr } from '../../src/lib/platform-node.js';
import { truth, sheetTable, scanned } from '../../tests/fixtures/sheets2.js';
import { extractFromPdf } from '../../src/lib/sheet-pipeline.js';
import { score } from './diagnose.js';
const t = truth('FC Test Feuilles'); const base = await sheetTable(t);
for (const [label, o] of [['incliné', { skew: 0.6 }], ['tourné 90°', { rotate: 90 }], ['flou + 120 dpi', { blur: 0.6, dpi: 120 }]] as const) {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { sheet, quality } = await extractFromPdf(new Uint8Array(await scanned(base, { ...o, seed })));
    const r = score(label, t, sheet);
    console.log(`${label} seed ${seed} : confiance ${quality} · champs ${Object.values(r.fields).filter(Boolean).length}/4 · joueurs bon n° ${r.players.correct}/29 · statut ${r.players.starterOk}/29 · événements ${r.events.correct}/8 · inventés ${r.events.wrong.length}`);
  }
}
await shutdownOcr();
