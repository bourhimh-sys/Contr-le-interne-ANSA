import fs from 'node:fs';
import { truth, sheetFrmf } from '../../tests/fixtures/sheets2.js';
fs.writeFileSync(process.argv[2], await sheetFrmf(truth('FC Test Feuilles')));
