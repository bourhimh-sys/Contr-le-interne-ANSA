// Feuilles de match SCANNÉES (images sans texte) : reconnaissance de caractères (OCR) avec le modèle français local.
// Ces tests sont plus longs (≈ 1 à 2 minutes par document). Les documents sont fictifs, rendus puis numérisés
// (inclinaison, rotation de 90°, zones masquées) pour éprouver la lecture dans des conditions réalistes.
import { describe, it, expect, afterAll } from 'vitest';
import { shutdownOcr } from '../src/lib/platform-node.js';
import { extractFromPdf } from '../src/lib/sheet-pipeline.js';
import { buildDraft, computeChecks } from '../src/lib/sheet-draft.js';
import { nameSimilarity, norm } from '../src/lib/matchsheet.js';
import { truth, sheetTable, scanned, sheetFrmf } from './fixtures/sheets2.js';

const V = (x: any) => (x && typeof x === 'object' && 'value' in x ? x.value : x);
const t = truth('FC Test Feuilles');
const T = 400_000;
afterAll(async () => { await shutdownOcr(); });

function players(s: any) {
  let ok = 0; const invented: string[] = [];
  for (const side of ['home', 'away'] as const) {
    const truthList = side === 'home' ? t.homePlayers : t.awayPlayers;
    for (const p of s[side].players) {
      const tp = truthList.find((x) => nameSimilarity(`${x.nom} ${x.prenom}`, V(p.name) ?? '') >= 0.7);
      // nom mal lu mais ligne bien identifiée (même numéro, même prénom) : lecture à corriger, pas une invention
      const sameRow = truthList.find((x) => x.n === V(p.number) && norm(V(p.name) ?? '').includes(norm(x.prenom)));
      if (!tp && !sameRow) invented.push(V(p.name)); else if (tp && tp.n === V(p.number) && tp.starter === V(p.starter)) ok++;
    }
  }
  return { ok, invented };
}

describe('OCR des feuilles scannées', () => {
  it('scan incliné : en-tête, joueurs et événements lus, provenance OCR et confiance indiquées', async () => {
    const { sheet, doc } = await extractFromPdf(new Uint8Array(await scanned(await sheetTable(t), { skew: 0.6 })));
    expect(doc.method).toBe('ocr');
    expect(V(sheet.date)).toBe('2026-10-12'); expect(V(sheet.score)).toEqual({ home: 2, away: 1 });
    expect(V(sheet.home.name)).toBe('FC Test Feuilles'); expect(V(sheet.away.name)).toBe('Olympique Fictif');
    expect(sheet.date.prov).toMatchObject({ method: 'ocr', page: 1 }); expect(sheet.date.prov!.confidence).toBeLessThanOrEqual(1);
    const r = players(sheet);
    expect(r.ok).toBeGreaterThanOrEqual(27);          // sur 29 : quelques noms mal lus restent à corriger (signalés)
    expect(r.invented).toEqual([]);
    // chaque événement est retrouvé (type, équipe, joueur) ; une minute illisible reste vide et est signalée, jamais devinée
    const key = (e: any) => `${V(e.side)}|${V(e.type)}|${V(e.number)}|${V(e.numberIn)}`;
    for (const e of t.events) expect(sheet.events.map(key), `${e.min}'`).toContain(`${e.side}|${e.type}|${e.n}|${e.nIn ?? null}`);
    expect(sheet.events.length).toBe(t.events.length);                     // aucun événement inventé
    const wrongMin = sheet.events.filter((e) => !t.events.some((x) => x.min === V(e.minute) && `${x.side}|${x.type}|${x.n}|${x.nIn ?? null}` === key(e)));
    expect(wrongMin.every((e) => V(e.minute) == null)).toBe(true);           // pas de minute fausse
    expect(wrongMin.length).toBeLessThanOrEqual(2);
    const ctx = { clubNames: ['FC Test Feuilles'], roster: [], aliases: new Map(), season: { start_date: '2026-07-01', end_date: '2027-06-30' } };
    const checks = computeChecks(buildDraft(sheet, ctx, { team_id: 1, competition_id: 1 }), ctx);
    for (const e of wrongMin) expect(checks.some((c) => c.ref === e.id && /minute/.test(c.message))).toBe(true);
  }, T);

  it('page tournée de 90° : redressée et signalée', async () => {
    const { sheet, doc } = await extractFromPdf(new Uint8Array(await scanned(await sheetTable(t), { rotate: 90 })));
    expect(doc.pages[0].rotation).not.toBe(0);
    expect(sheet.warnings.join(' ')).toMatch(/tourn|orient/i);
    expect(V(sheet.date)).toBe('2026-10-12');
    expect(players(sheet).ok).toBeGreaterThanOrEqual(24);
  }, T);

  it('document partiellement illisible : rien n’est inventé, les manques sont signalés', async () => {
    const pdf = await scanned(await sheetTable(t), { mask: [{ x: 600, y: 360, w: 560, h: 60 }, { x: 40, y: 1130, w: 700, h: 40 }] });
    const { sheet } = await extractFromPdf(new Uint8Array(pdf));
    const r = players(sheet);
    expect(r.invented).toEqual([]);
    expect(sheet.away.players.length).toBeLessThan(t.awayPlayers.length);   // zone masquée : joueurs non lus, pas devinés
    // vu du club visiteur, la composition incomplète est signalée
    const ctx = { clubNames: ['Olympique Fictif'], roster: [], aliases: new Map(), season: { start_date: '2026-07-01', end_date: '2027-06-30' } };
    const checks = computeChecks(buildDraft(sheet, ctx, { team_id: 1, competition_id: 1 }), ctx);
    expect(checks.some((c) => c.id === 'titulaires_moins' || c.id === 'compo_vide')).toBe(true);
    // un événement dont le numéro est masqué garde un numéro vide (jamais deviné)
    const e62 = sheet.events.find((e) => V(e.minute) === 62);
    if (e62) expect([5, null]).toContain(V(e62.number));
  }, T);

  it('feuille FRMF scannée (3 pages, tableaux quadrillés) : joueurs, statuts et événements, rien d’inventé', async () => {
    const tf = truth('FC Test Feuilles');
    const { sheet, doc } = await extractFromPdf(new Uint8Array(await scanned(await sheetFrmf(tf), { skew: 0.5, pages: 'all' })));
    expect(doc.method).toBe('ocr'); expect(sheet.layout).toBe('frmf');
    expect(V(sheet.date)).toBe('2026-10-12'); expect(V(sheet.score)).toEqual({ home: 2, away: 1 });
    let ok = 0; const total = tf.homePlayers.length + tf.awayPlayers.length;
    for (const [side, list] of [['home', tf.homePlayers], ['away', tf.awayPlayers]] as const) for (const p of list) {
      const g = sheet[side].players.find((x) => nameSimilarity(V(x.name) ?? '', `${p.nom} ${p.prenom}`) >= 0.8);
      if (g && V(g.number) === p.n && V(g.starter) === p.starter) ok++;
    }
    expect(ok).toBeGreaterThanOrEqual(total - 3);
    // aucun statut faux : les titulaires sont toujours les 11 premiers de chaque liste
    for (const side of ['home', 'away'] as const) expect(sheet[side].players.filter((p) => V(p.starter)).length).toBe(11);
    const key = (e: any) => `${V(e.side)}|${V(e.type)}|${V(e.number)}|${V(e.numberIn)}`;
    const found = tf.events.filter((e) => sheet.events.some((x) => key(x) === `${e.side}|${e.type}|${e.n}|${e.nIn ?? null}`));
    expect(found.length).toBeGreaterThanOrEqual(tf.events.length - 1);
    expect(sheet.events.filter((e) => V(e.minute) != null && !tf.events.some((x) => x.min === V(e.minute)))).toEqual([]);   // pas de minute inventée
  }, T);
});
