import { truth, sheetTable } from '../../tests/fixtures/sheets2.js';
import { extractFromPdf } from '../../src/lib/sheet-pipeline.js';
const V = (x: any) => (x && typeof x === 'object' && 'value' in x ? x.value : x);
const { sheet } = await extractFromPdf(new Uint8Array(await sheetTable(truth())));
for (const e of sheet.events) console.log(V(e.minute), V(e.type), V(e.number), V(e.name), V(e.numberIn), V(e.nameIn), e.flags);
