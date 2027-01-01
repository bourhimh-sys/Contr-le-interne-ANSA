// =====================================================================
// Feuilles de match FICTIVES « réalistes » pour le diagnostic et les tests de non-régression.
// Elles ne reproduisent aucun formulaire officiel existant : elles imitent des structures courantes
// (tableaux à colonnes, dates de naissance, licences, tableau d'événements, scans, page tournée…).
// Chaque fixture est générée à partir d'une « vérité terrain » (TRUTH) qui sert de référence aux tests.
// =====================================================================
import PDFDocument from 'pdfkit';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FONTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/fonts');

export interface TPlayer { n: number; nom: string; prenom: string; lic: string; ne: string; starter: boolean; cap?: boolean; in?: number; out?: number }
export interface TEvent { min: number; side: 'home' | 'away'; type: 'but' | 'but_penalty' | 'but_csc' | 'carton_jaune' | 'carton_rouge' | 'remplacement'; n: number; nIn?: number }
export interface Truth {
  date: string; competition: string; round: string; season: string; venue: string; referee: string;
  home: string; away: string; score: [number, number]; halftime: [number, number];
  homeCoach: string; awayCoach: string; homePlayers: TPlayer[]; awayPlayers: TPlayer[]; events: TEvent[];
}

export function truth(homeName = 'FC Test Feuilles'): Truth {
  const H: TPlayer[] = [
    [1, 'BENALI', 'Yassine'], [2, 'EL AMRANI', 'Youssef'], [3, 'OUBAHA', 'Hamza'], [4, 'ZIANI', 'Karim'], [5, 'AÏT LHOU', 'Brahim'], [6, 'IDRISSI', 'Mehdi'],
    [7, 'NACIRI', 'Anas'], [8, 'TAHIRI', 'Omar'], [9, 'BOUZID', 'Ayoub'], [10, 'LAHLOU', 'Réda'], [11, 'SAÏDI', 'Ilyas'],
    [12, 'FARÈS', 'Adam'], [14, 'KABBAJ', 'Nabil'], [15, 'MOUSSAOUI', 'Taha'], [16, 'RAMI', 'Ismaïl'], [17, 'BOUZID', 'Amine'],
  ].map(([n, nom, prenom], i) => ({ n: n as number, nom: nom as string, prenom: prenom as string, lic: String(26100100 + i), ne: `${String(3 + i).padStart(2, '0')}/0${1 + (i % 9)}/${1996 + (i % 9)}`, starter: i < 11, cap: n === 8 }));
  const A: TPlayer[] = [
    [1, 'ALAOUI', 'Sami'], [3, 'BERRADA', 'Ali'], [4, 'CHAKIR', 'Driss'], [5, 'DAOUDI', 'Fouad'], [6, 'ESSAFI', 'Jalal'], [7, 'FILALI', 'Hicham'],
    [8, 'GHALI', 'Saïd'], [9, 'HAJJI', 'Nordine'], [10, 'IRAQI', 'Walid'], [11, 'JAMAI', 'Zakaria'], [13, 'KHALFI', 'Imad'], [16, 'LAMRANI', 'Tarik'], [17, 'MANSOURI', 'Hakim'],
  ].map(([n, nom, prenom], i) => ({ n: n as number, nom: nom as string, prenom: prenom as string, lic: String(26200100 + i), ne: `1${i % 9}/1${i % 3}/199${i % 9}`, starter: i < 11, cap: n === 6 }));
  const ev: TEvent[] = [
    { min: 23, side: 'home', type: 'but', n: 9 }, { min: 40, side: 'home', type: 'carton_jaune', n: 4 }, { min: 55, side: 'away', type: 'but', n: 10 },
    { min: 60, side: 'home', type: 'remplacement', n: 7, nIn: 14 }, { min: 62, side: 'away', type: 'carton_jaune', n: 5 }, { min: 70, side: 'away', type: 'remplacement', n: 11, nIn: 16 },
    { min: 78, side: 'home', type: 'but_penalty', n: 14 }, { min: 85, side: 'home', type: 'remplacement', n: 9, nIn: 17 },
  ];
  for (const e of ev) if (e.type === 'remplacement') {
    const team = e.side === 'home' ? H : A;
    team.find((p) => p.n === e.n)!.out = e.min; team.find((p) => p.n === e.nIn)!.in = e.min;
  }
  return { date: '2026-10-12', competition: 'Championnat Division Amateur 2', round: 'Journée 7', season: '2026-2027', venue: 'Stade Municipal Exemple', referee: 'ARBITRE Fictif',
    home: homeName, away: 'Olympique Fictif', score: [2, 1], halftime: [1, 0], homeCoach: 'COACH Fictif', awayCoach: 'AUTRE Coach', homePlayers: H, awayPlayers: A, events: ev };
}

function render(draw: (d: PDFKit.PDFDocument) => void, opts: { layout?: 'portrait' | 'landscape' } = {}): Promise<Buffer> {
  return new Promise((resolve) => {
    const d = new PDFDocument({ size: 'A4', layout: opts.layout ?? 'portrait', margin: 24, font: path.join(FONTS, 'DejaVuSans.ttf') });
    d.registerFont('R', path.join(FONTS, 'DejaVuSans.ttf')); d.registerFont('B', path.join(FONTS, 'DejaVuSans-Bold.ttf'));
    const chunks: Buffer[] = []; d.on('data', (c) => chunks.push(c)); d.on('end', () => resolve(Buffer.concat(chunks)));
    draw(d); d.end();
  });
}
const EV_LABEL: Record<string, string> = { but: 'But', but_penalty: 'But (pén.)', but_csc: 'But c.s.c.', carton_jaune: 'Avertissement', carton_rouge: 'Expulsion', remplacement: 'Remplacement' };

/**
 * Mise en page « tableau » : deux tableaux côte à côte (N° | Nom | Prénom | Licence | Né le | Entrée | Sortie),
 * puis un tableau d'événements (Min | Équipe | N° | Joueur | Événement).
 * Options : jitter = décalage aléatoire des colonnes (colonnes mal alignées), numberLast = numéro en dernière colonne,
 * mutate = modifications pour créer des incohérences.
 */
export function sheetTable(t: Truth, o: { jitter?: number; numberLast?: boolean; seed?: number; extraEvents?: TEvent[]; scoreOverride?: [number, number] } = {}) {
  let seed = o.seed ?? 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  const J = () => (o.jitter ? rnd() * 2 * o.jitter : 0);
  return render((d) => {
    const W = 595, L = 24;
    d.font('B').fontSize(11).text('LIGUE RÉGIONALE FICTIVE DE FOOTBALL', L, 24, { width: W - 48, align: 'center' });
    d.fontSize(13).text('FEUILLE DE MATCH', L, 40, { width: W - 48, align: 'center' });
    d.font('R').fontSize(8);
    d.rect(L, 60, W - 48, 58).stroke();
    d.text(`Saison : ${t.season}`, L + 6, 66); d.text(`Compétition : ${t.competition}`, L + 150, 66); d.text(`${t.round}`, L + 430, 66);
    d.text(`Date du match : ${t.date.split('-').reverse().join('/')}`, L + 6, 80); d.text('Heure : 15h00', L + 150, 80); d.text(`Stade : ${t.venue}`, L + 260, 80);
    d.text(`Arbitre central : ${t.referee}`, L + 6, 94); d.text('Assistant 1 : ASSISTANT Un', L + 200, 94); d.text('Commissaire : DÉLÉGUÉ Fictif', L + 390, 94);
    const sc = o.scoreOverride ?? t.score;
    d.font('B').fontSize(10).text(`${t.home}   ${sc[0]} - ${sc[1]}   ${t.away}`, L, 126, { width: W - 48, align: 'center' });
    d.font('R').fontSize(8).text(`(Mi-temps : ${t.halftime[0]} - ${t.halftime[1]})`, L, 140, { width: W - 48, align: 'center' });

    const col = o.numberLast
      ? { lic: 0, nom: 44, prenom: 102, ne: 150, in: 198, out: 222, n: 250 }
      : { n: 0, nom: 16, prenom: 74, lic: 124, ne: 166, in: 212, out: 240 };
    const head = o.numberLast ? ['Licence', 'Nom', 'Prénom', 'Né le', 'Ent.', 'Sort.', 'N°'] : ['N°', 'Nom', 'Prénom', 'Licence', 'Né le', 'Ent.', 'Sort.'];
    const keys = o.numberLast ? ['lic', 'nom', 'prenom', 'ne', 'in', 'out', 'n'] : ['n', 'nom', 'prenom', 'lic', 'ne', 'in', 'out'];
    const X0 = [L, o.numberLast ? 312 : 300];
    let y = 160;
    d.font('B').fontSize(8);
    d.text(`Équipe recevante : ${t.home}`, X0[0], y); d.text(`Équipe visiteuse : ${t.away}`, X0[1], y); y += 14;
    d.text('TITULAIRES', X0[0], y); d.text('TITULAIRES', X0[1], y); y += 12;
    const header = () => { d.font('B').fontSize(7); for (const [s, x0] of X0.entries()) keys.forEach((k, i) => d.text(head[i], x0 + (col as any)[k], y)); y += 11; d.font('R'); };
    header();
    const row = (p: TPlayer | undefined, x0: number) => {
      if (!p) return;
      const vals: Record<string, string> = { n: String(p.n), nom: p.nom + (p.cap ? ' (C)' : ''), prenom: p.prenom, lic: p.lic, ne: p.ne, in: p.in != null ? `${p.in}'` : '', out: p.out != null ? `${p.out}'` : '' };
      for (const k of keys) if (vals[k]) d.fontSize(7).text(vals[k], x0 + (col as any)[k] + J(), y + J() * 0.3, { lineBreak: false });
    };
    const hs = t.homePlayers.filter((p) => p.starter), as = t.awayPlayers.filter((p) => p.starter);
    for (let i = 0; i < 11; i++) { row(hs[i], X0[0]); row(as[i], X0[1]); y += 11; }
    y += 4; d.font('B').fontSize(8).text('REMPLAÇANTS', X0[0], y); d.text('REMPLAÇANTS', X0[1], y); y += 12; header();
    const hr = t.homePlayers.filter((p) => !p.starter), ar = t.awayPlayers.filter((p) => !p.starter);
    for (let i = 0; i < Math.max(hr.length, ar.length); i++) { row(hr[i], X0[0]); row(ar[i], X0[1]); y += 11; }
    y += 4; d.font('R').fontSize(7.5).text(`Entraîneur : ${t.homeCoach}`, X0[0], y); d.text(`Entraîneur : ${t.awayCoach}`, X0[1], y); y += 20;

    d.font('B').fontSize(8).text('ÉVÉNEMENTS DU MATCH', L, y); y += 12;
    const ec = [L, L + 40, L + 170, L + 200, L + 330];
    ['Min', 'Équipe', 'N°', 'Joueur', 'Événement'].forEach((h, i) => d.fontSize(7).text(h, ec[i], y)); y += 11; d.font('R');
    const all = [...t.events, ...(o.extraEvents ?? [])].sort((a, b) => a.min - b.min);
    const name = (side: 'home' | 'away', n: number) => { const p = (side === 'home' ? t.homePlayers : t.awayPlayers).find((x) => x.n === n); return p ? `${p.nom} ${p.prenom}` : '?'; };
    for (const e of all) {
      const surname = (side: 'home' | 'away', n: number) => (side === 'home' ? t.homePlayers : t.awayPlayers).find((x) => x.n === n)?.nom ?? '?';
      const pl = e.type === 'remplacement' ? `${e.n} / ${e.nIn}` : String(e.n);
      const who = e.type === 'remplacement' ? `Sort. ${surname(e.side, e.n)} / Ent. ${surname(e.side, e.nIn!)}` : name(e.side, e.n);
      [`${e.min}'`, e.side === 'home' ? t.home : t.away, pl, who, EV_LABEL[e.type]].forEach((v, i) => d.fontSize(7).text(v, ec[i] + J() * 0.5, y, { lineBreak: false, width: i === 3 ? 125 : undefined, ellipsis: i === 3 }));
      y += 11;
    }
    y += 10; d.fontSize(7).text('Observations : Néant', L, y); d.text('Page 1/1', W - 80, 810);
  });
}

// ------------------------------------------------------------ Documents numérisés (scans)
function tmp(name: string) { return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'feuille-')), name); }
/** Transforme un PDF texte en PDF « scanné » (image seule) : rendu 150 dpi, bruit léger, rotation optionnelle, zones masquées. */
export async function scanned(pdf: Buffer, o: { rotate?: number; skew?: number; mask?: { x: number; y: number; w: number; h: number }[]; dpi?: number; blur?: number; seed?: number; pages?: 'first' | 'all' } = {}): Promise<Buffer> {
  const src = tmp('src.pdf'); fs.writeFileSync(src, pdf);
  const base = src.replace(/\.pdf$/, '');
  const all = o.pages === 'all';
  execFileSync('pdftoppm', ['-r', String(o.dpi ?? 150), '-gray', '-png', ...(all ? [] : ['-singlefile']), src, base]);
  const dir = path.dirname(base);
  const pngs = all ? fs.readdirSync(dir).filter((f) => /^src-\d+\.png$/.test(f)).sort().map((f) => path.join(dir, f)) : [`${base}.png`];
  const imgs = pngs.map((png, k) => {
    const out = `${base}-scan-${k}.png`;
    const args = [png];
    if (k === 0) for (const m of o.mask ?? []) args.push('-fill', 'gray20', '-draw', `rectangle ${m.x},${m.y} ${m.x + m.w},${m.y + m.h}`);
    if (o.blur) args.push('-blur', `0x${o.blur}`);
    args.push('-seed', String((o.seed ?? 42) + k), '-attenuate', '0.25', '+noise', 'Gaussian');   // bruit reproductible
    if (o.skew) args.push('-background', 'white', '-rotate', String(o.skew));
    if (o.rotate) args.push('-rotate', String(o.rotate));
    args.push('-depth', '8', out);
    execFileSync('convert', args);
    return fs.readFileSync(out);
  });
  return new Promise((resolve) => {
    const landscape = o.rotate === 90 || o.rotate === 270;
    const d = new PDFDocument({ size: 'A4', layout: landscape ? 'landscape' : 'portrait', margin: 0, autoFirstPage: false });
    const chunks: Buffer[] = []; d.on('data', (c) => chunks.push(c)); d.on('end', () => resolve(Buffer.concat(chunks)));
    for (const img of imgs) { d.addPage({ size: 'A4', layout: landscape ? 'landscape' : 'portrait', margin: 0 }); d.image(img, 0, 0, { width: d.page.width, height: d.page.height }); }
    d.end();
  });
}

/**
 * Réplique FICTIVE du modèle électronique FRMF (« FRMF — www.frmf.ma | FEUILLE DU MATCH ») : mêmes intitulés et même disposition
 * (en-tête à droite, noms des clubs + score, sigles, liste des joueurs N° | Joueur | Licence | Type T/R sur deux moitiés,
 * page 2 : Changements, Buts, Avertis, Expulsés, Blessés, Officiels du match). Les noms et licences sont inventés.
 */
export function sheetFrmf(t: Truth, o: { shortHome?: string; shortAway?: string; goalType?: Record<number, string>; red?: { side: 'home' | 'away'; n: number; min: number; role?: string }[] } = {}) {
  const sh = o.shortHome ?? 'FCTF', sa = o.shortAway ?? 'OLF';
  const lic = (p: TPlayer, i: number) => `${String(10000 + i * 37).padStart(6, '0')}M9${i % 10}`;
  const nm = (p: TPlayer) => `${p.nom.charAt(0)}${p.nom.slice(1).toLowerCase()} ${p.prenom.toUpperCase()}`;
  return render((d) => {
    const foot = (pg: number) => { d.font('R').fontSize(6).text('FRMF — www.frmf.ma | FEUILLE DU MATCH', 12, 815, { lineBreak: false }); d.text(`Date de génération du fichier : ${t.date.split('-').reverse().join('-')} 18:45 - Page | ${pg}`, 427, 815, { lineBreak: false }); };
    d.font('R').fontSize(7);
    d.text("Compositions vérifiées par l'arbitre", 46, 20, { lineBreak: false }); d.text('Feuille de match', 251, 20, { lineBreak: false });
    const hdr: [string, string, number][] = [['Saison', t.season, 20], ['Catégorie', 'Senior', 36], ['Date', t.date, 49], ['Heure', '15:00', 63], ['Terrain', t.venue, 76]];
    for (const [l, v, y] of hdr) { d.text(l, 405, y, { lineBreak: false }); d.text(v, 465, y, { lineBreak: false }); }
    d.text('(Ville Fictive)', 477, 84, { lineBreak: false });
    d.text('Fédération Royale Marocaine de Football', 26, 84, { lineBreak: false });
    d.fontSize(8).text(t.competition, 239, 114, { lineBreak: false }); d.text(t.round, 278, 126, { lineBreak: false });
    d.fontSize(9).text(t.home, 120, 146, { lineBreak: false }); d.text(t.away, 372, 146, { lineBreak: false });
    d.fontSize(10).text(String(t.score[0]), 180, 157, { lineBreak: false }); d.text(String(t.score[1]), 410, 157, { lineBreak: false });
    d.fontSize(7).text(`${sh} (Senior)`, 20, 172, { lineBreak: false }); d.text(`${sa} (Senior)`, 520, 172, { lineBreak: false });
    d.text('Maillot équipe recevante', 52, 225, { lineBreak: false }); d.text('Maillot équipe visiteuse', 338, 225, { lineBreak: false });
    d.fontSize(8).text('Liste des joueurs convoqués au match', 201, 244, { lineBreak: false });
    d.fontSize(6.5);
    const cols = (x: number, a: string[]) => { d.text(a[0], x + 2, 0, { continued: false }); };
    let y = 269;
    for (const [x, lab] of [[22, 'N°'], [62, "Joueurs d'équipe recevante"], [220, 'Licence'], [271, 'Type'], [306, 'N°'], [348, "Joueurs d'équipe visiteuse"], [504, 'Licence'], [555, 'Type']] as [number, string][]) d.text(lab, x, y, { lineBreak: false });
    void cols;
    const ord = (ps: TPlayer[]) => [...ps.filter((p) => p.starter), ...ps.filter((p) => !p.starter)];
    const H = ord(t.homePlayers), A = ord(t.awayPlayers);
    for (let i = 0; i < Math.max(H.length, A.length); i++) {
      y += 13.5;
      const ph = H[i], pa = A[i];
      if (ph) { d.text(String(ph.n), 24, y, { lineBreak: false }); d.text(nm(ph) + (ph.cap ? ' (C)' : '') + (ph.n === 1 ? ' (G)' : ''), 80, y, { lineBreak: false }); d.text(lic(ph, i), 217, y, { lineBreak: false }); d.text(ph.starter ? 'T' : 'R', 278, y, { lineBreak: false }); }
      if (pa) { d.text(String(pa.n), 309, y, { lineBreak: false }); d.text(nm(pa) + (pa.cap ? ' (C)' : ''), 370, y, { lineBreak: false }); d.text(lic(pa, i + 50), 501, y, { lineBreak: false }); d.text(pa.starter ? 'T' : 'R', 563, y, { lineBreak: false }); }
    }
    y += 22; d.fontSize(8).text("Liste des officiels d'équipes convoqués au match", 174, y, { lineBreak: false }); d.fontSize(6.5);
    y += 25; d.text('Equipe recevante', 77, y, { lineBreak: false }); d.text('Licence', 235, y, { lineBreak: false }); d.text('Equipe visiteuse', 363, y, { lineBreak: false }); d.text('Licence', 520, y, { lineBreak: false });
    y += 16; d.text('Fictif ENTRAINEURUN', 75, y, { lineBreak: false }); d.text('Fictif TECHNIQUEDEUX', 366, y, { lineBreak: false });
    d.text('003750M83', 232, y + 7, { lineBreak: false }); d.text('COACH', 103, y + 12, { lineBreak: false }); d.text('COACH', 388, y + 7, { lineBreak: false }); d.text('006185M82', 517, y + 14, { lineBreak: false });
    foot(1);
    // ---- page 2
    d.addPage(); d.fontSize(7).text(`${sh} (Senior)`, 134, 55, { lineBreak: false }); d.text(`${sa} (Senior)`, 415, 55, { lineBreak: false });
    const byN = (side: 'home' | 'away', n: number) => (side === 'home' ? t.homePlayers : t.awayPlayers).find((p) => p.n === n)!;
    const twoSide = (title: string, heads: [number, string][], rows: Record<'home' | 'away', string[][]>, x0: Record<'home' | 'away', number[]>, yStart: number) => {
      d.fontSize(8).text(title, 286 - title.length * 2, yStart, { lineBreak: false }); d.fontSize(6.5);
      let yy = yStart + 25; for (const [x, l] of heads) d.text(l, x, yy, { lineBreak: false });
      const n = Math.max(rows.home.length, rows.away.length, 1);
      for (let i = 0; i < n; i++) {
        yy += 14;
        for (const side of ['home', 'away'] as const) {
          const r = rows[side][i];
          if (!r) { if (i === 0) d.text('Rien à signaler', side === 'home' ? 130 : 415, yy, { lineBreak: false }); continue; }
          r.forEach((v, k) => d.text(v, x0[side][k], yy, { lineBreak: false }));
        }
      }
      return yy;
    };
    const ev = (side: 'home' | 'away', types: string[]) => t.events.filter((e) => e.side === side && types.includes(e.type)).sort((a, b) => a.min - b.min);
    const subs = { home: ev('home', ['remplacement']).map((e) => [String(e.n), nm(byN('home', e.n)), String(e.nIn), nm(byN('home', e.nIn!)), `${e.min}'`]), away: ev('away', ['remplacement']).map((e) => [String(e.n), nm(byN('away', e.n)), String(e.nIn), nm(byN('away', e.nIn!)), `${e.min}'`]) };
    let yy = twoSide('Changements', [[22, 'N°'], [72, 'Sortant'], [144, 'N°'], [193, 'Entrant'], [262, 'Minute'], [306, 'N°'], [354, 'Sortant'], [423, 'N°'], [475, 'Entrant'], [546, 'Minute']], subs, { home: [25, 52, 146, 176, 271], away: [309, 340, 426, 462, 556] }, 76);
    const gt = (e: TEvent) => o.goalType?.[e.min] ?? (e.type === 'but_penalty' ? 'Penalty' : e.type === 'but_csc' ? 'Contre son camp' : 'Régulier');
    const goals = { home: ev('home', ['but', 'but_penalty', 'but_csc']).map((e) => [String(e.n), nm(byN('home', e.n)).toLowerCase(), gt(e), String(e.min)]), away: ev('away', ['but', 'but_penalty', 'but_csc']).map((e) => [String(e.n), nm(byN('away', e.n)).toLowerCase(), gt(e), String(e.min)]) };
    yy = twoSide('Buts', [[22, 'N°'], [110, 'Joueur'], [226, 'Type'], [262, 'Minute'], [306, 'N°'], [394, 'Joueur'], [510, 'Type'], [546, 'Minute']], goals, { home: [25, 100, 222, 272], away: [309, 390, 505, 556] }, yy + 20);
    const cards = { home: ev('home', ['carton_jaune']).map((e) => [String(e.n), nm(byN('home', e.n)), 'Joueur', `${e.min}'`]), away: ev('away', ['carton_jaune']).map((e) => [String(e.n), nm(byN('away', e.n)), 'Joueur', `${e.min}'`]) };
    yy = twoSide("Joueurs ou officiels d'équipes avertis", [[22, 'N°'], [109, 'Nom'], [221, 'Role'], [262, 'Minute'], [306, 'N°'], [393, 'Nom'], [505, 'Role'], [546, 'Minute']], cards, { home: [25, 80, 219, 271], away: [309, 366, 503, 556] }, yy + 20);
    const reds = { home: (o.red ?? []).filter((r) => r.side === 'home').map((r) => [String(r.n), nm(byN('home', r.n)), r.role ?? 'Joueur', `${r.min}'`]), away: (o.red ?? []).filter((r) => r.side === 'away').map((r) => [String(r.n), nm(byN('away', r.n)), r.role ?? 'Joueur', `${r.min}'`]) };
    yy = twoSide("Joueurs ou officiels d'équipes expulsés", [[22, 'N°'], [83, 'Nom'], [194, 'Role'], [262, 'Minute'], [306, 'N°'], [367, 'Nom'], [479, 'Role'], [546, 'Minute']], reds, { home: [25, 80, 194, 271], away: [309, 366, 479, 556] }, yy + 20);
    yy = twoSide('Joueurs blessés', [[22, 'N°'], [138, 'Nom'], [262, 'Minute'], [306, 'N°'], [422, 'Nom'], [546, 'Minute']], { home: [], away: [] }, { home: [25, 120, 271], away: [309, 400, 556] }, yy + 20);
    yy += 30; d.fontSize(8).text('Les officiels du match', 242, yy, { lineBreak: false }); d.fontSize(6.5);
    yy += 25; d.text('Officiel', 169, yy, { lineBreak: false }); d.text('Rôle', 417, yy, { lineBreak: false });
    for (const [nmx, role] of [['ASSISTANT Deux', 'Arbitre Assistant 2'], ['ASSISTANT Un', 'Arbitre Assistant 1'], [t.referee, 'Arbitre'], ['COMMISSAIRE Fictif', 'Commissaire du Match']]) { yy += 13; d.text(nmx, 150, yy, { lineBreak: false }); d.text(role, 400, yy, { lineBreak: false }); }
    foot(2);
  });
}
