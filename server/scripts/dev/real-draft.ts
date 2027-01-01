import fs from 'node:fs';
import { extractFromPdf } from '../../src/lib/sheet-pipeline.js';
import { buildDraft, computeChecks } from '../../src/lib/sheet-draft.js';
const { sheet } = await extractFromPdf(new Uint8Array(fs.readFileSync(process.argv[2])));
for (const names of [['ANSA'], ['Najah Souss Agadir'], ['Association Najah Souss'], ['Najah Souss'], ['Club Ass. Souk Sebt'], ['FC Démonstration']]) {
  const ctx = { clubNames: names, roster: [], aliases: new Map(), season: { start_date: '2026-07-01', end_date: '2027-06-30' } };
  const d = buildDraft(sheet, ctx, { team_id: 1, competition_id: 1 });
  console.log(names[0], '=>', d.club_side.value, d.club_side.prov?.source);
  if (names[0] === 'ANSA') for (const c of computeChecks(d, ctx)) console.log('   ', c.severity, c.id, c.message.slice(0, 120));
}
