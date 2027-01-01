import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createWorker } from 'tesseract.js';
import { flattenWords } from '../../src/lib/platform-node.js';
const require = createRequire(import.meta.url);
const LANG = path.join(path.dirname(require.resolve('@tesseract.js-data/fra/package.json')), '4.0.0_best_int');
const w = await createWorker('fra', 1, { langPath: LANG, gzip: true, cacheMethod: 'none' } as any);
for (const params of [{}, { preserve_interword_spaces: '1', user_defined_dpi: '216' }]) {
  await w.setParameters(params as any);
  const r: any = await w.recognize(fs.readFileSync(process.argv[2]), {}, { blocks: true, text: true });
  const words = flattenWords(r.data);
  console.log(JSON.stringify(params), 'text licences', (r.data.text.match(/\b\d{6}[MN]\d{2}\b/g) ?? []).length, 'words', words.length, 'word licences', words.filter((x) => /^\d{6}[MN]\d{2}$/.test(x.text)).length);
}
await w.terminate(); process.exit(0);
