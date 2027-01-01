import fs from 'node:fs';
import { truth, sheetTable, scanned } from '../../tests/fixtures/sheets2.js';
fs.writeFileSync(process.argv[2], await scanned(await sheetTable(truth()), { rotate: 90 }));
