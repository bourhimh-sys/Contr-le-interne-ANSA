import fs from 'node:fs';
import { truth, sheetTable, scanned } from '../../tests/fixtures/sheets2.js';
const out = process.argv[2]; const club = process.argv[3] ?? 'FC Démonstration'; const scan = process.argv[4] === 'scan';
const t = truth(club); t.date = process.argv[5] ?? t.date;
let pdf = await sheetTable(t); if (scan) pdf = await scanned(pdf, { skew: 0.6 });
fs.writeFileSync(out, pdf); console.log('ok', out);
