// Diagnostic : compare la lecture d'une feuille de match à la vérité terrain des fixtures.
// Usage : npx tsx scripts/dev/diagnose.ts [v1|v2]
import fs from 'node:fs';
import { truth, sheetTable, scanned, Truth } from '../../tests/fixtures/sheets2.js';
import { pdfLines } from '../../src/lib/pdftext.js';
import { parseSheet, norm } from '../../src/lib/matchsheet.js';

export interface Score { label: string; fields: Record<string, boolean>; players: { expected: number; found: number; correct: number; starterOk: number; wrongNumber: string[]; missing: string[] }; events: { expected: number; correct: number; wrong: string[]; missing: string[] } }

const V = (x: any) => (x && typeof x === 'object' && 'value' in x ? x.value : x);
const C = (x: any) => norm(String(x ?? '')).replace(/[^a-z]/g, '');
export function score(label: string, t: Truth, s: any): Score {
  const fields = {
    date: s.date?.value === t.date || s.date === t.date,
    competition: norm(String(s.competition?.value ?? s.competition ?? '')) === norm(t.competition),
    equipes: [s.home?.name?.value ?? s.home?.name, s.away?.name?.value ?? s.away?.name].map((x: any) => norm(String(x ?? ''))).join('|') === [t.home, t.away].map(norm).join('|'),
    score: JSON.stringify([s.score?.value?.home ?? s.score?.home, s.score?.value?.away ?? s.score?.away]) === JSON.stringify(t.score),
  };
  const P = { expected: 0, found: 0, correct: 0, starterOk: 0, wrongNumber: [] as string[], missing: [] as string[] };
  for (const side of ['home', 'away'] as const) {
    const tp = side === 'home' ? t.homePlayers : t.awayPlayers;
    const got = (s[side]?.players ?? []) as any[];
    P.expected += tp.length; P.found += got.length;
    for (const p of tp) {
      const g = got.find((x) => C(V(x.name)).includes(C(p.nom)) && C(V(x.name)).includes(C(p.prenom)));
      if (!g) { P.missing.push(`${side}:${p.n} ${p.nom}`); continue; }
      const num = V(g.number);
      if (num === p.n) P.correct++; else P.wrongNumber.push(`${side}:${p.nom} lu ${num}`);
      if (V(g.starter) === p.starter) P.starterOk++;
    }
  }
  const E = { expected: t.events.length, correct: 0, wrong: [] as string[], missing: [] as string[] };
  const evs = (s.events ?? []).map((e: any) => ({ type: V(e.type), minute: V(e.minute), side: V(e.side), number: V(e.number), numberIn: V(e.numberIn) }));
  const used = new Set<number>();
  for (const te of t.events) {
    const i = evs.findIndex((e: any, k: number) => !used.has(k) && e.type === te.type && e.minute === te.min && e.side === te.side && e.number === te.n && (te.type !== 'remplacement' || e.numberIn === te.nIn));
    if (i >= 0) { used.add(i); E.correct++; } else E.missing.push(`${te.min}' ${te.side} ${te.type} ${te.n}${te.nIn ? '→' + te.nIn : ''}`);
  }
  evs.forEach((e: any, k: number) => { if (!used.has(k)) E.wrong.push(`${e.minute}' ${e.side} ${e.type} ${e.number}${e.numberIn != null ? '→' + e.numberIn : ''}`); });
  return { label, fields, players: P, events: E };
}

export async function fixtures() {
  const t = truth();
  const table = await sheetTable(t);
  return [
    { label: 'A. Tableau texte', t, pdf: table },
    { label: 'B. Colonnes décalées, n° en fin', t, pdf: await sheetTable(t, { jitter: 9, numberLast: true }) },
    { label: 'C. Scan (OCR)', t, pdf: await scanned(table, { skew: 0.6 }) },
    { label: 'D. Scan tourné 90°', t, pdf: await scanned(table, { rotate: 90 }) },
    { label: 'E. Scan partiellement illisible', t, pdf: await scanned(table, { mask: [{ x: 600, y: 360, w: 560, h: 60 }, { x: 40, y: 1130, w: 700, h: 40 }] }) },
  ];
}

if (process.argv[1]?.endsWith('diagnose.ts')) {
  const which = process.argv[2] ?? 'v1';
  const out: Score[] = [];
  for (const f of await fixtures()) {
    fs.writeFileSync(`/tmp/claude-0/-home-claude/7bb403d6-c726-5ce5-a6a4-4d2c3982783b/scratchpad/fixture-${f.label[0]}.pdf`, f.pdf);
    let s: any;
    if (which === 'v1') { const t = await pdfLines(f.pdf); s = parseSheet(t.lines, t.pageWidth); (s as any).__chars = t.chars; }
    else { await import('../../src/lib/platform-node.js'); const m = await import('../../src/lib/sheet-pipeline.js'); s = (await m.extractFromPdf(new Uint8Array(f.pdf))).sheet; }
    const r = score(f.label, f.t, s); out.push(r);
    console.log(`\n=== ${r.label}${s.__chars != null ? ` (texte extrait : ${s.__chars} caractères)` : ''}`);
    console.log('  champs :', Object.entries(r.fields).map(([k, v]) => `${k} ${v ? 'OK' : 'ÉCHEC'}`).join(' · '));
    console.log(`  joueurs : ${r.players.found} lus / ${r.players.expected} attendus ; ${r.players.correct} avec bon numéro ; ${r.players.starterOk} bon statut titulaire/remplaçant`);
    if (r.players.missing.length) console.log('    manquants :', r.players.missing.slice(0, 8).join(', '), r.players.missing.length > 8 ? `… (+${r.players.missing.length - 8})` : '');
    if (r.players.wrongNumber.length) console.log('    numéro faux :', r.players.wrongNumber.slice(0, 6).join(', '));
    console.log(`  événements : ${r.events.correct}/${r.events.expected} corrects ; ${r.events.wrong.length} erronés ou inventés`);
    if (r.events.missing.length) console.log('    manqués :', r.events.missing.join(' | '));
    if (r.events.wrong.length) console.log('    erronés :', r.events.wrong.slice(0, 8).join(' | '));
    if (process.env.DUMP) { for (const sd of ['home', 'away']) console.log('   ', sd, (s[sd]?.players ?? []).map((p: any) => `${V(p.number)}:${V(p.name)}${V(p.starter) ? '' : '(R)'}${p.name?.flags ? '!' + p.name.flags : ''}`).join(' | ')); console.log('    avert.', s.warnings); for (const e of s.events ?? []) if (e.flags?.length) console.log('    ev', V(e.minute), V(e.type), V(e.number), V(e.numberIn), e.flags); }
  }
}
