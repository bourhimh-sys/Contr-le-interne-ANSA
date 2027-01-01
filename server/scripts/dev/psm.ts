import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createWorker } from 'tesseract.js';
const require = createRequire(import.meta.url);
const LANG = path.join(path.dirname(require.resolve('@tesseract.js-data/fra/package.json')), '4.0.0_best_int');
const w = await createWorker('fra', 1, { langPath: LANG, gzip: true, cacheMethod: 'none' } as any);
for (const f of process.argv.slice(2)) for (const psm of ['3', '4', '6', '11', '12']) {
  await w.setParameters({ tessedit_pageseg_mode: psm as any, preserve_interword_spaces: '1' } as any);
  const r: any = await w.recognize(fs.readFileSync(f));
  const t = r.data.text as string;
  const lic = (t.match(/\b\d{6}[MN]\d{2}\b/g) ?? []).length;
  const tr = (t.match(/(^|\s)[TR](\s|$)/gm) ?? []).length;
  console.log(path.basename(f), 'psm', psm, 'licences', lic, 'T/R', tr, 'conf', Math.round(r.data.confidence));
}
await w.terminate();
