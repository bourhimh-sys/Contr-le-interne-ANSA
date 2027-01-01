import fs from 'node:fs';
import { PV1, PV2, minutesPdf, minutesDocx } from '../../tests/fixtures/minutes.js';
const S = process.argv[2];
fs.writeFileSync(`${S}/pv1.pdf`, await minutesPdf(PV1, { pages: true }));
fs.writeFileSync(`${S}/pv2.docx`, await minutesDocx(PV2));
