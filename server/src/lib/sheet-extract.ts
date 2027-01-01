// =====================================================================
// Étape B — Extraction structurée d'une feuille de match à partir des lignes/cellules du document.
// Chaque valeur conserve sa provenance : page, texte source, confiance, méthode (texte, OCR, déduit).
// Rien n'est inventé : une information absente reste vide (value = null).
// Gère : tableaux à colonnes (avec en-têtes, colonnes décalées, numéro en fin de ligne, dates de naissance,
// licences, colonnes Entrée/Sortie), deux équipes côte à côte ou l'une après l'autre, tableau d'événements,
// sections Buts / Remplacements / Avertissements / Expulsions, ligne de score orientée par les noms d'équipes.
// =====================================================================
import type { DocText, Line, Cell } from './doctext.js';
import { pageLines } from './doctext.js';
import { norm, nameTokens, teamSimilarity, nameSimilarity, type Side, type EventType } from './matchsheet.js';

export interface Prov { page: number | null; source: string | null; confidence: number; method: 'texte' | 'ocr' | 'deduit' | 'calcule' | 'manuel' }
export interface F<T> { value: T | null; prov: Prov | null; flags?: string[] }
export interface XPlayer { key: string; side: Side; number: F<number>; name: F<string>; license: F<string>; birth: F<string>; starter: F<boolean>; captain: boolean; minute_in: F<number>; minute_out: F<number> }
export interface XEvent { id: string; type: F<EventType>; minute: F<number>; side: F<Side>; number: F<number>; name: F<string>; numberIn: F<number>; nameIn: F<string>; origin: 'evenements' | 'tableau'; flags: string[] }
export interface XTeam { name: F<string>; alias?: F<string>; coach: F<string>; players: XPlayer[] }
export interface XSheet {
  date: F<string>; time: F<string>; season: F<string>; competition: F<string>; round: F<string>; venue: F<string>; city: F<string>; referee: F<string>;
  officials: { role: string; name: F<string> }[]; home: XTeam; away: XTeam; score: F<{ home: number; away: number }>; halftime: F<{ home: number; away: number }>;
  events: XEvent[]; layout: 'tableau' | 'deux_colonnes' | 'sequentielle' | 'frmf';
  category?: F<string>; staff?: { side: Side; name: F<string>; role: string | null }[]; injured?: { side: Side; number: number | null; name: string; minute: number | null }[]; pages: { declared: number | null; read: number }; warnings: string[];
}

export const none = <T>(): F<T> => ({ value: null, prov: null });
export const fv = <T>(value: T | null, prov: Prov | null, flags?: string[]): F<T> => (value == null ? { value: null, prov: null, ...(flags?.length ? { flags } : {}) } : { value, prov, ...(flags?.length ? { flags } : {}) });
export const src = (l: Line, conf?: number, method?: Prov['method']): Prov => ({ page: l.page, source: l.text.slice(0, 220), confidence: Math.round((conf ?? l.conf) * 100) / 100, method: method ?? l.method });

// ------------------------------------------------------------ Vocabulaire
const MONTHS: Record<string, number> = { janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12 };
export function findDate(text: string): string | null {
  let m = text.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; const mo = +m[2], d = +m[1];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  m = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = norm(text).match(/\b(\d{1,2})(?:er)?\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\s+(\d{4})\b/);
  if (m) return `${m[3]}-${String(MONTHS[m[2]]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}
const DATE_RE = /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/;
const LIC_RE = /^[A-Z]{0,4}[-/]?\d{5,}(?:[-/]\d+)*[A-Z]?$/i;
const NUM_RE = /^(?:n[°o]|°)?\s*(\d{1,3})[.)]?$/i;
/** Sépare les cellules collées par la mise en page (« 26100101EL AMRANI » → licence + nom). */
function splitGlued(cells: Cell[]): Cell[] {
  return cells.flatMap((c) => {
    const m = c.text.match(/^(\S*?\d{5,}(?:[-/]\d+)*)\s*(\p{L}.*)$/u) || c.text.match(/^(.*\p{L})\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4})$/u);
    if (!m) return [c];
    const k = (m[1].length / c.text.length) * (c.x1 - c.x0);
    return [{ ...c, text: m[1], x1: c.x0 + k }, { ...c, text: m[2], x0: c.x0 + k + 1 }];
  });
}
const MIN_RE = /^(\d{1,3})\s*(?:\+\s*(\d{1,2}))?\s*(?:['’′"`´°!]|mn|min|e|ème|eme)?$/i;
const CAP_RE = /\s*(\((?:c|cap)\)|\[c\]|\bcap(?:itaine)?\.?(?=\s|$))\s*/i;
const STAFF_RE = /\b(entraineur|coach|adjoint|preparateur|medecin|docteur|kine|soigneur|dirigeant|delegue|intendant|responsable|staff|officiel|arbitre|assistant|commissaire|observateur|signature|visa|cachet)\b/;

const HEAD: [string, RegExp][] = [
  ['n', /^(n°|n o|no|n|num|numero|maillot|dossard|#)$/], ['nom', /^(nom|noms|nom et prenoms?|nom prenoms?|nom & prenom|joueurs?|nom du joueur|nom - prenom)$/], ['prenom', /^prenoms?$/],
  ['lic', /^(licences?|lic|n° licence|licence n°|n° de licence|no licence|matricule)$/], ['ne', /^(ne le|nee le|ne\(e\) le|date de naissance|naissance|ddn|date naiss\.?)$/],
  ['in', /^(entree|ent\.?|min\.? entree|entre)$/], ['out', /^(sortie|sort\.?|min\.? sortie)$/], ['cj', /^(cj|avert\.?|avertissement|carton jaune|jaune)$/], ['cr', /^(cr|expul\.?|expulsion|carton rouge|rouge)$/],
  ['buts', /^(buts?|but\(s\))$/], ['cap', /^(cap\.?|capitaine)$/], ['poste', /^(poste|pos\.?)$/], ['statut', /^(t\/r|statut|tit\.?\/rem\.?)$/],
];
const EV_HEAD: [string, RegExp][] = [
  ['min', /^(min\.?|minute|mn|temps|mins?)$/], ['equipe', /^(equipe|club|eq\.?)$/], ['n', /^(n°|no|n|num|numero|maillot|n° maillot)$/], ['joueur', /^(joueurs?|nom|nom du joueur|joueur\(s\))$/],
  ['type', /^(evenements?|type|fait|faits de jeu|nature|action|motif)$/], ['entrant', /^(entrant|joueur entrant|entree)$/], ['sortant', /^(sortant|joueur sortant|sortie)$/],
];
const headKey = (t: string, vocab: [string, RegExp][]) => { const n = norm(t).replace(/[:.]$/, '').trim(); return vocab.find(([, re]) => re.test(n))?.[0] ?? null; };

const SECTIONS: [string, RegExp][] = [
  ['titulaires', /^\W*(titulaires?|onze de depart|11 de depart|equipe de depart|joueurs titulaires)\b/], ['remplacants', /^\W*(remplacants?|substituts?|reservistes?|suppleants?|banc)\b/],
  ['buts', /^\W*(buts?|buteurs?|realisations?)\b(?!\s*[:]?\s*\d+\s*[-–])/], ['remplacements', /^\W*(remplacements?|changements?)\b/], ['avertissements', /^\W*(avertissements?|cartons? jaunes?)\b/],
  ['expulsions', /^\W*(expulsions?|cartons? rouges?)\b/], ['evenements', /^\W*(evenements?( du match)?|faits de jeu|deroulement du match)\b/],
  ['fin', /^\W*(observations?|reserves?|incidents?|rapport( de l'arbitre)?|signatures?|staff technique|encadrement|officiels? du match)\b/],
];
const sectionOf = (t: string) => { const n = norm(t); if (n.split(/[:：]/)[0].length > 40) return null; return SECTIONS.find(([, re]) => re.test(n))?.[0] ?? null; };

export function eventType(raw: string): { type: EventType | null; flags: string[] } {
  const n = norm(raw); const flags: string[] = [];
  if (/\b(c\.?\s?s\.?\s?c\.?|contre son camp)\b/.test(n)) return { type: 'but_csc', flags };
  if (/(2e|2eme|second|deuxieme)\s+avert/.test(n)) { flags.push('second_avertissement'); return { type: 'carton_rouge', flags }; }
  if (/\b(expul\w*|carton rouge|cr|rouge)\b/.test(n)) return { type: 'carton_rouge', flags };
  if (/\b(avert\w*|carton jaune|cj|jaune)\b/.test(n)) return { type: 'carton_jaune', flags };
  if (/\b(rempl\w*|changement|chgt)\b/.test(n)) return { type: 'remplacement', flags };
  if (/\b(but|buts|goal)\b/.test(n)) return { type: /\b(pen\w*|penalty|p\.?\s?n?)\b|\(p\)/.test(n) ? 'but_penalty' : 'but', flags };
  if (/\b(pen\w*|penalty)\b/.test(n)) return { type: 'but_penalty', flags };
  return { type: null, flags };
}
export function parseMinute(raw: string): number | null {
  const t = raw.replace(/\s+/g, '').replace(/[’′"`´!°]/g, "'");
  const m = t.match(/^(\d{1,3})(?:\+(\d{1,2}))?'?(?:mn|min|e|ème|eme)?$/i) || t.match(/(\d{1,3})(?:\+(\d{1,2}))?'/);
  if (!m) return null;
  const v = +m[1] + (m[2] ? +m[2] : 0);
  return v <= 150 ? v : null;
}

// ------------------------------------------------------------ Valeurs étiquetées (« Date : … »)
const STOP = "date|heure|stade|terrain|lieu|ville|arbitres?|assistants?|commissaire|delegue|competition|championnat|journee|saison|score|resultat|mi-temps|equipe(?:\\s+\\w+)?|club(?:\\s+\\w+)?|categorie|coup d'envoi|entraineur|page|division|poule|groupe";
function findLabel(lines: Line[], labels: string, skip?: (l: Line) => boolean): { value: string; line: Line; conf: number } | null {
  const re = new RegExp(`(?:^|\\s)(?:${labels})\\s*(?:n°|no|\\d)?\\s*[:：]\\s*(.+?)\\s*(?=$|\\s+(?:${STOP})\\s*(?:n°|no|\\d)?\\s*[:：])`, 'i');
  const reAlone = new RegExp(`^(?:${labels})\\s*(?:n°|no)?\\s*[:：]?$`, 'i');
  for (const l of lines) {
    if (skip?.(l)) continue;
    for (let i = 0; i < l.cells.length; i++) {
      const c = l.cells[i]; const n = norm(c.text);
      const m = n.match(re);
      if (m) { const start = n.indexOf(m[1]); const v = c.text.slice(start, start + m[1].length).trim(); if (v) return { value: v, line: l, conf: c.conf }; }
      if (reAlone.test(n) && l.cells[i + 1]) return { value: l.cells[i + 1].text.trim(), line: l, conf: Math.min(c.conf, l.cells[i + 1].conf) };
    }
  }
  return null;
}

// ------------------------------------------------------------ Tableaux
interface Col { key: string; x0: number; x1: number }
interface Group { cols: Col[]; x0: number; x1: number }
function headerGroups(l: Line, vocab: [string, RegExp][]): Group[] | null {
  const mapped = l.cells.flatMap((c) => {
    const k = headKey(c.text, vocab); if (k) return [{ key: k, x0: c.x0, x1: c.x1 }];
    // cellule fusionnée par la mise en page ou l'OCR (« Nom Prénom », « Entrée Sortie »)
    const parts = c.text.split(/\s+/); if (parts.length < 2) return [];
    const ks = parts.map((p) => headKey(p, vocab)); if (ks.some((k) => !k)) return [];
    const w = (c.x1 - c.x0) / parts.length; return ks.map((k, i) => ({ key: k!, x0: c.x0 + i * w, x1: c.x0 + (i + 1) * w }));
  });
  if (new Set(mapped.map((m) => m.key)).size < 3 || mapped.length < l.cells.length * 0.6) return null;
  const groups: Group[] = []; let cur: Col[] = [];
  for (const m of mapped.sort((a, b) => a.x0 - b.x0)) {
    if (cur.some((c) => c.key === m.key)) { groups.push({ cols: cur, x0: cur[0].x0, x1: cur[cur.length - 1].x1 }); cur = []; }
    cur.push(m);
  }
  if (cur.length) groups.push({ cols: cur, x0: cur[0].x0, x1: cur[cur.length - 1].x1 });
  return groups.filter((g) => g.cols.length >= 2);
}
/** Affecte chaque cellule à la colonne d'en-tête la plus proche (tolère les colonnes décalées). */
function assign(cells: Cell[], g: Group): Record<string, Cell[]> {
  const out: Record<string, Cell[]> = {};
  for (const c of cells) {
    let best = g.cols[0], bd = Infinity;
    for (const col of g.cols) {
      const overlap = Math.min(c.x1, col.x1 + 6) - Math.max(c.x0, col.x0 - 6);
      const d = Math.abs(c.x0 - col.x0) - (overlap > 0 ? Math.min(overlap, 12) : 0);
      if (d < bd) { bd = d; best = col; }
    }
    (out[best.key] ??= []).push(c);
  }
  return out;
}

/** Confusions OCR fréquentes dans les noms (« llyas » → « Ilyas », « KABBA] » → « KABBAJ »). Signalées, jamais silencieuses. */
export function ocrFixName(name: string): { value: string; changed: boolean } {
  const v = name.split(' ').map((w) => w.replace(/^1(?=[a-z]{1,})/, 'I').replace(/^l(?=[bcdfghjkmnpqrstvwxz][a-zà-ÿ])/, 'I').replace(/^ll(?=[a-zà-ÿ])/, 'Il').replace(/^l(?=[A-Z]{2})/, 'I').replace(/(?<=[A-Z]{2})\]$/, 'J').replace(/\|/g, 'I').replace(/(?<=[A-Z])0(?=[A-Z])/g, 'O')).join(' ');
  return { value: v, changed: v !== name };
}

// ------------------------------------------------------------ Lignes de joueurs
interface Tok { t: string; conf: number }
function tokens(cells: Cell[]): Tok[] { return cells.flatMap((c) => c.text.split(/\s+/).filter(Boolean).map((t) => ({ t, conf: c.conf }))); }
const isNameTok = (t: string) => /^[\p{L}][\p{L}'’.-]*$/u.test(t) && !/^(c|cap|g|gb)$/i.test(t);

interface RawPlayer { number: F<number>; name: F<string>; license: F<string>; birth: F<string>; captain: boolean; minute_in: F<number>; minute_out: F<number>; starterHint: boolean | null; flags: string[] }
function parsePlayerRow(cells: Cell[], line: Line, g: Group | null): RawPlayer | null {
  cells = splitGlued(cells);
  const all = cells.map((c) => c.text).join(' ');
  if (!all.trim() || STAFF_RE.test(norm(all)) || sectionOf(all)) return null;
  const flags: string[] = [];
  let cols: Record<string, Cell[]> = {};
  if (g) cols = assign(cells, g);
  const conf = (cs?: Cell[]) => (cs?.length ? Math.min(...cs.map((c) => c.conf)) : line.conf);
  let number: number | null = null, numConf = 0, numRaw: string | null = null;
  let license: string | null = null, birth: string | null = null; let captain = CAP_RE.test(all);
  let minIn: number | null = null, minOut: number | null = null; let starterHint: boolean | null = null;
  const nameParts: string[] = []; let nameConf = 1;
  const take = (key: string) => { const cs = cols[key]; delete cols[key]; return cs; };
  if (g) {
    const n = take('n'); if (n) { const t = n.map((c) => c.text).join(' ').trim(); numRaw = t; const m = t.match(NUM_RE); if (m) { number = +m[1]; numConf = conf(n); } }
    const l = take('lic'); if (l) {
      // la colonne licence peut contenir un nom décalé : il est rendu à la colonne Nom (en tête)
      const other: Cell[] = [];
      for (const c of l) { if (LIC_RE.test(c.text.trim())) license ??= c.text.trim(); else if (/\p{L}{2}/u.test(c.text)) other.push(c); else (cols.__rest ??= []).push(c); }
      if (other.length) cols.nom = [...other, ...(cols.nom ?? [])];
    }
    const b = take('ne'); if (b) { const d = findDate(b.map((c) => c.text).join(' ')); if (d) birth = d; }
    const ci = take('in'); if (ci) minIn = parseMinute(ci.map((c) => c.text).join(''));
    const co = take('out'); if (co) minOut = parseMinute(co.map((c) => c.text).join(''));
    const cap = take('cap'); if (cap && /\b(c|x|cap|oui)\b/i.test(cap.map((c) => c.text).join(' '))) captain = true;
    const st = take('statut'); if (st) { const v = norm(st.map((c) => c.text).join(' ')); if (/^t/.test(v)) starterHint = true; else if (/^r/.test(v)) starterHint = false; }
    for (const k of ['nom', 'prenom']) { const cs = take(k); if (cs) { nameParts.push(cs.map((c) => c.text).join(' ')); nameConf = Math.min(nameConf, conf(cs)); } }
    for (const k of ['cj', 'cr', 'buts', 'poste']) take(k);
  }
  // Cellules restantes (ou absence d'en-tête) : classement par contenu
  const rest = g ? Object.values(cols).flat() : cells;
  const toks = tokens(rest.sort((a, b) => a.x0 - b.x0));
  const nameToks: string[] = [];
  toks.forEach((tk, i) => {
    const t = tk.t.replace(CAP_RE, '');
    if (!t) return;
    if (DATE_RE.test(t)) { birth ??= findDate(t); return; }
    if (LIC_RE.test(t) && /\d{5,}/.test(t)) { license ??= t; return; }
    const nm = t.match(NUM_RE);
    if (nm && (i === 0 || i === toks.length - 1) && number == null) { number = +nm[1]; numConf = tk.conf; numRaw = t; return; }
    if (MIN_RE.test(t) && /['’′"`´°!]|mn|min/i.test(t)) { const m = parseMinute(t); if (m != null) { if (minIn == null && minOut == null) (minOut = m); else if (minIn == null) minIn = m; flags.push('minute_sans_colonne'); } return; }
    if (isNameTok(t)) { nameToks.push(t); nameConf = Math.min(nameConf, tk.conf); }
  });
  if (nameToks.length) nameParts.push(nameToks.join(' '));
  let name = nameParts.join(' ').replace(CAP_RE, ' ').replace(/\s+/g, ' ').trim();
  if (name && (headKey(name, HEAD) || nameTokens(name).filter((t) => t.length >= 2).length === 0)) name = '';
  if (!name) return null;
  if (line.method === 'ocr') { const f = ocrFixName(name); if (f.changed) { flags.push(`ocr_corrige:${name}`); name = f.value; } }
  if (number == null && !license) return null;                 // ni numéro ni licence : pas une ligne de joueur
  if (number != null && number > 99) { flags.push(`numero_illisible:${numRaw}`); number = null; }
  if (number == null && numRaw) flags.push(`numero_illisible:${numRaw}`);
  const p = (v: any, c: number, method?: Prov['method']) => (v == null ? null : src(line, c, method));
  return {
    number: fv(number, p(number, numConf || line.conf)), name: fv(name, p(name, nameConf)), license: fv(license, p(license, line.conf)), birth: fv(birth, p(birth, line.conf)),
    captain, minute_in: fv(minIn, p(minIn, line.conf)), minute_out: fv(minOut, p(minOut, line.conf)), starterHint, flags,
  };
}

// ------------------------------------------------------------ Événements (texte libre et tableaux)
const NUMS_IN = (t: string) => [...t.replace(/\d{1,3}\s*(?:\+\s*\d{1,2})?\s*['’′"`´!°]/g, ' ').matchAll(/(?:n[°o]\s*|#)?\b(\d{1,2})\b/gi)].map((m) => +m[1]);
interface Role { role: 'in' | 'out'; at: number; name: string | null }
/** Repère les rôles entrant/sortant dans un texte de remplacement (« Sort. X / Ent. Y », « Y remplace X », « X remplacé par Y »…). */
function subRoles(text: string): Role[] {
  // normalisation caractère par caractère : les positions restent alignées sur le texte d'origine (noms gardés tels qu'écrits)
  const n = [...text].map((c) => { const x = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); return x.length === 1 ? x : c; }).join('');
  const roles: Role[] = [];
  const cue = /\b(sort\w*|s\.|out|ent\w*|e\.|in|remplace par|remplacee? par|remplace|pour|par)(?=[\s.:/]|$)/g; let m: RegExpExecArray | null;
  const marks: { at: number; kind: string; len: number }[] = [];
  while ((m = cue.exec(n))) marks.push({ at: m.index, kind: m[1], len: m[0].length });
  const clean = (x: string) => x.replace(/\d{1,3}\s*(?:\+\s*\d{1,2})?\s*['’′"`´!°]/g, ' ').replace(/(?:n[°o]|#)\s*\d{1,2}|\b\d{1,2}\b/gi, ' ').replace(/[\/;,|()]+/g, ' ')
    .replace(/^[\s.:–-]+|[\s.:–-]+$/g, '').replace(/\s+/g, ' ').trim() || null;
  const seg = (i: number) => clean(text.slice(marks[i].at + marks[i].len, i + 1 < marks.length ? marks[i + 1].at : undefined));
  marks.forEach((mk, i) => {
    const k = mk.kind;
    if (/^(sort|s\.|out)/.test(k)) roles.push({ role: 'out', at: mk.at, name: seg(i) });
    else if (/^(ent|e\.|in$)/.test(k)) roles.push({ role: 'in', at: mk.at, name: seg(i) });
    else if (/^remplacee? par$/.test(k)) { roles.push({ role: 'out', at: 0, name: clean(text.slice(0, mk.at)) }); roles.push({ role: 'in', at: mk.at, name: seg(i) }); }
    else if (k === 'remplace' || k === 'pour') { roles.push({ role: 'in', at: 0, name: clean(text.slice(0, mk.at)) }); roles.push({ role: 'out', at: mk.at, name: seg(i) }); }
  });
  const seen = new Set<string>(); return roles.filter((r) => (seen.has(r.role) ? false : (seen.add(r.role), true)));
}

function teamSideOf(text: string, home: string | null, away: string | null): Side | null {
  const n = norm(text).replace(/[^a-z0-9 ]/g, ' ').trim();
  if (/^(a|rec|recevant|recevante|loc|locale|local|dom|domicile|l|eq a|equipe a|1)$/.test(n)) return 'home';
  if (/^(b|vis|visiteur|visiteuse|ext|exterieur|v|eq b|equipe b|2)$/.test(n)) return 'away';
  const h = home ? teamSimilarity(text, home) : 0, a = away ? teamSimilarity(text, away) : 0;
  if (Math.max(h, a) < 0.6 || h === a) return null;
  return h > a ? 'home' : 'away';
}

// ------------------------------------------------------------ Analyse complète
export function extractSheet(doc: DocText): XSheet {
  const lines: Line[] = doc.pages.flatMap((p) => pageLines(p));
  const warnings: string[] = [];
  const pageWidth = doc.pages[0]?.width ?? 595;

  // Repérage des lignes de tableau de joueurs (pour ne pas y chercher la date du match)
  const isPlayerish = (l: Line) => l.cells.some((c) => DATE_RE.test(c.text.trim())) && l.cells.some((c) => NUM_RE.test(c.text.trim()) || LIC_RE.test(c.text.trim()));

  // -------- En-tête
  const lab = (labels: string) => findLabel(lines, labels, isPlayerish);
  const toF = (r: ReturnType<typeof findLabel>, conv?: (v: string) => any, method?: Prov['method']) => { if (!r) return none<any>(); const v = conv ? conv(r.value) : r.value; return fv(v, v == null ? null : src(r.line, r.conf, method)); };
  let date = toF(lab("date du match|date de la rencontre|date|le"), findDate);
  if (date.value == null) {
    // date non étiquetée : seulement dans l'en-tête (avant le premier tableau), confiance réduite
    const head = lines.slice(0, Math.max(8, Math.floor(lines.length * 0.2))).filter((l) => !isPlayerish(l));
    const cands = head.map((l) => ({ l, d: findDate(l.text) })).filter((x) => x.d);
    if (cands.length) date = fv(cands[0].d, src(cands[0].l, cands[0].l.conf * 0.7, 'deduit'), cands.length > 1 && new Set(cands.map((c) => c.d)).size > 1 ? ['plusieurs_dates'] : undefined);
  }
  const tm = lab("heure|coup d'envoi"); const time = tm ? fv((tm.value.match(/(\d{1,2})\s*[h:]\s*(\d{2})/) ?? []).slice(1).join(':') || null, src(tm.line, tm.conf)) : none<string>();
  const seasonR = lab('saison'); const season = seasonR ? fv((seasonR.value.match(/(20\d{2})\s*[-/]\s*(20\d{2}|\d{2})/) ?? [])[0]?.replace(/\s/g, '').replace('/', '-') ?? null, src(seasonR.line, seasonR.conf)) : none<string>();
  let competition = toF(lab('competition|championnat|epreuve|tournoi'));
  if (competition.value == null) {
    const l = lines.slice(0, 15).find((x) => { const n = norm(x.text); return /\b(championnat|coupe|division|botola|tournoi|excellence|honneur)\b/.test(n) && !/^(ligue|federation|frmf)\b/.test(n) && !/feuille de match/.test(n) && n.length < 90; });
    if (l) competition = fv(l.text.trim(), src(l, l.conf * 0.8, 'deduit'));
  }
  let round = none<string>();
  for (const l of lines.slice(0, 25)) {
    const n = norm(l.text);
    const m = n.match(/\b(?:journee|journ\.)\s*(?:n°|no)?\s*[:]?\s*(\d{1,2})\b/) || n.match(/\b(\d{1,2})\s*(?:e|eme|ere)\s+journee\b/) || n.match(/\b(1\/(?:2|4|8|16|32)(?: de finale)?|finale|demi-finale|quarts? de finale|huitiemes? de finale|seiziemes? de finale|\d{1,2}(?:e|eme|er) tour)\b/);
    if (m) { round = fv(/^\d+$/.test(m[1]) ? `Journée ${m[1]}` : m[1], src(l)); break; }
  }
  if (competition.value) competition.value = competition.value
    .replace(/\s*[-–,(]?\s*(?:journ[ée]e|j\.)\s*(?:n°\s*)?\d{1,2}.*$/i, '')
    .replace(/\s*[-–,(]?\s*(?:\d{1,2}\s*(?:e|ème|eme|ère|ere)\s+journ[ée]e|1\/(?:2|4|8|16|32)(?:\s*de\s*finale)?|finale|demi-finale|quarts? de finale|huitièmes? de finale|seizièmes? de finale|\d{1,2}\s*(?:e|ème|er)\s+tour).*$/i, '')
    .replace(/\s*[-–]\s*$/, '').trim() || null;
  const venue = toF(lab('stade|terrain|lieu|enceinte'));
  const city = toF(lab('ville'));
  const referee = toF(lab('arbitre central|arbitre principal|arbitre de champ|arbitre'));
  const officials: XSheet['officials'] = [];
  for (const [role, re] of [['Assistant 1', 'assistant 1|1er assistant|arbitre assistant 1'], ['Assistant 2', 'assistant 2|2e assistant|arbitre assistant 2'], ['4e arbitre', '4e arbitre|quatrieme arbitre'], ['Commissaire', 'commissaire|delegue du match|delegue']] as const) {
    const r = lab(re); if (r) officials.push({ role, name: fv(r.value, src(r.line, r.conf)) });
  }
  // Pages déclarées (« Page 1/2 »)
  let declared: number | null = null;
  for (const l of lines) { const m = norm(l.text).match(/\bpage\s*(\d+)\s*(?:\/|sur)\s*(\d+)\b/); if (m) declared = Math.max(declared ?? 0, +m[2]); }

  // -------- Équipes et score
  let homeName = toF(lab('equipe recevante|club recevant|equipe locale|recevant|locale|domicile|equipe a|club a'));
  let awayName = toF(lab('equipe visiteuse|club visiteur|visiteurs?|visiteuse|exterieur|equipe b|club b'));
  let score = none<{ home: number; away: number }>(); let halftime = none<{ home: number; away: number }>();
  const SCORE_LINE = /^(.{3,}?)\s+(\d{1,2})\s*[-–:]\s*(\d{1,2})\s+(.{3,})$/;
  for (const l of lines) {
    const clean = l.text.replace(/\s+/g, ' ').replace(/\(.*?\)/g, '').trim();
    const m = clean.match(SCORE_LINE);
    if (!m || /[:：]/.test(m[1]) || /[:：]/.test(m[4]) || /\d{2,}/.test(m[1] + m[4]) || isPlayerish(l)) continue;
    const a = m[1].trim(), b = m[4].trim(); const ga = +m[2], gb = +m[3];
    let orient: 'direct' | 'inverse' | null = null;
    if (homeName.value && awayName.value) {
      const d = teamSimilarity(a, homeName.value) + teamSimilarity(b, awayName.value), r = teamSimilarity(a, awayName.value) + teamSimilarity(b, homeName.value);
      if (Math.max(d, r) >= 1.2) orient = d >= r ? 'direct' : 'inverse';
    } else { homeName = fv(a, src(l, l.conf, 'deduit')); awayName = fv(b, src(l, l.conf, 'deduit')); orient = 'direct'; }
    if (orient) { score = fv(orient === 'direct' ? { home: ga, away: gb } : { home: gb, away: ga }, src(l), orient === 'inverse' ? ['score_reoriente'] : undefined); break; }
  }
  if (score.value == null) {
    const r = lab('score final|score|resultat final|resultat');
    const m = r?.value.match(/(\d{1,2})\s*[-–:]\s*(\d{1,2})/);
    if (r && m) score = fv({ home: +m[1], away: +m[2] }, src(r.line, r.conf));
  }
  {
    const r = lab('mi-temps|mi temps|1ere periode|premiere periode|score a la mi-temps');
    const m = r?.value.match(/(\d{1,2})\s*[-–:]\s*(\d{1,2})/) ?? (() => { for (const l of lines) { const n = norm(l.text); const k = n.search(/mi-temps|mi temps/); if (k >= 0) { const mm = n.slice(k).match(/(\d{1,2})\s*[-–:]\s*(\d{1,2})/); if (mm) return Object.assign(mm, { line: l }); } } return null; })();
    if (m) halftime = fv({ home: +m[1], away: +m[2] }, src((r?.line ?? (m as any).line) as Line));
  }

  // -------- Parcours des lignes : tableaux de joueurs, sections, événements
  const home: XTeam = { name: homeName, coach: none(), players: [] }, away: XTeam = { name: awayName, coach: none(), players: [] };
  const events: XEvent[] = []; let evId = 0;
  let groups: Group[] | null = null; let evGroup: Group | null = null;
  let splitX: number | null = null; let leftSide: Side = 'home';
  let section: string | null = null; const starterBy: Record<Side, boolean | null> = { home: null, away: null };
  let seqSide: Side | null = null; let layout: XSheet['layout'] = 'sequentielle';
  let lastEvent: { ev: XEvent; group: Group } | null = null;
  let secSide: Side | null = null;   // dernière équipe citée dans une section d'événements (lignes renvoyées)

  // Position des libellés d'équipes pour savoir quelle colonne est l'équipe recevante
  for (const l of lines) {
    const hc = l.cells.find((c) => /^(equipe recevante|club recevant|equipe locale|equipe a)\b/.test(norm(c.text)));
    const ac = l.cells.find((c) => /^(equipe visiteuse|club visiteur|equipe b)\b/.test(norm(c.text)));
    if (hc && ac) { leftSide = hc.x0 <= ac.x0 ? 'home' : 'away'; splitX = Math.max(hc.x0, ac.x0) - 2; break; }
  }
  const sideOfX = (x: number): Side | null => (splitX == null ? null : x < splitX ? leftSide : leftSide === 'home' ? 'away' : 'home');
  const teamOf = (s: Side) => (s === 'home' ? home : away);
  const addEvent = (e: Omit<XEvent, 'id' | 'origin' | 'flags'> & { flags?: string[] }, origin: XEvent['origin'] = 'evenements') => {
    const ev: XEvent = { id: `e${++evId}`, origin, flags: e.flags ?? [], type: e.type, minute: e.minute, side: e.side, number: e.number, name: e.name, numberIn: e.numberIn, nameIn: e.nameIn };
    events.push(ev); return ev;
  };

  /** Événement en texte libre (sections « Buts », « Remplacements »…) */
  const freeEvent = (kind: string, raw: string, side: Side | null, l: Line, conf: number) => {
    if (!raw.trim()) return;
    const parts = kind === 'buts' ? raw.split(/[;,](?![^()]*\))/).map((x) => x.trim()).filter(Boolean) : [raw];
    for (const p of parts) {
      const t = eventType(p);
      const type: EventType | null = kind === 'buts' ? (t.type === 'but_csc' || t.type === 'but_penalty' ? t.type : 'but') : kind === 'avertissements' ? 'carton_jaune' : kind === 'expulsions' ? 'carton_rouge' : kind === 'remplacements' ? 'remplacement' : t.type;
      if (!type) continue;
      const mm = p.match(/(\d{1,3})\s*(?:\+\s*(\d{1,2}))?\s*(?:['’′"`´!°]|mn\b|min\b|e\b|ème\b|eme\b)/i) || p.match(/\bmin(?:ute)?\.?\s*(\d{1,3})/i);
      const minute = mm ? Math.min(150, +mm[1] + (mm[2] ? +mm[2] : 0)) : null;
      const nums = NUMS_IN(p.replace(/(\d{1,3})\s*(\+\s*\d{1,2})?\s*(mn|min|e|ème|eme)\b/gi, ' '));
      const nameTxt = p.replace(/(\d{1,3})\s*(\+\s*\d{1,2})?\s*(['’′"`´!°]|mn\b|min\b|e\b|ème\b|eme\b)/gi, ' ').replace(/(n[°o]|#)\s*\d{1,2}|\(\d{1,2}\)|\b\d{1,2}\b/gi, ' ')
        .replace(/\b(but|buts|penalty|pen|sp|csc|contre son camp|avertissement|carton|jaune|rouge|expulsion|remplacement|entrant|sortant|entree|sortie|par|pour|remplace|min|minute|sort|ent)\b\.?/gi, ' ').replace(/[^\p{L}'’ .-]/gu, ' ').replace(/\s+/g, ' ').trim();
      const prov = src(l, conf);
      if (minute == null && !nums.length && nameTxt.length < 3) continue;
      if (type === 'remplacement') {
        if (nums.length < 2 && !subRoles(p).length) continue;
        const roles = subRoles(p); let out = nums[0] ?? null, inn = nums[1] ?? null; const flags: string[] = [];
        const rIn = roles.find((r) => r.role === 'in'), rOut = roles.find((r) => r.role === 'out');
        if (rIn && rOut) { if (rIn.at < rOut.at && nums.length >= 2) { inn = nums[0]; out = nums[1]; } }
        else if (!/(→|->|>|\bpar\b)/.test(p)) flags.push('sens_incertain');
        addEvent({ type: fv(type, prov), minute: fv(minute, minute == null ? null : prov), side: fv(side, side ? prov : null), number: fv(out, out == null ? null : prov), name: none(), numberIn: fv(inn, inn == null ? null : prov), nameIn: none(), flags });
      } else {
        addEvent({ type: fv(type, prov), minute: fv(minute, minute == null ? null : prov), side: fv(side, side ? prov : null), number: fv(nums[0] ?? null, nums.length ? prov : null), name: fv(nameTxt.length >= 3 ? nameTxt : null, prov), numberIn: none(), nameIn: none(), flags: t.flags });
      }
    }
  };
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const splitByTeam = (text: string, fallback: Side | null): { side: Side | null; text: string }[] => {
    const marks: { i: number; len: number; side: Side }[] = [];
    for (const [side, name] of [['home', home.name.value], ['away', away.name.value]] as [Side, string | null][]) {
      if (!name) continue; const g = new RegExp(`${esc(name)}\\s*[:：]`, 'gi'); let m: RegExpExecArray | null;
      while ((m = g.exec(text))) marks.push({ i: m.index, len: m[0].length, side });
    }
    if (!marks.length) {
      const m = text.match(/^([^:：]{3,60})[:：]\s*(.+)$/);
      const s = m ? teamSideOf(m[1], home.name.value, away.name.value) : null;
      return s ? [{ side: s, text: m![2] }] : [{ side: fallback, text }];
    }
    marks.sort((a, b) => a.i - b.i);
    const out: { side: Side | null; text: string }[] = []; const head = text.slice(0, marks[0].i).replace(/[;,]\s*$/, '').trim();
    if (head) out.push({ side: fallback, text: head });
    marks.forEach((mk, k) => out.push({ side: mk.side, text: text.slice(mk.i + mk.len, k + 1 < marks.length ? marks[k + 1].i : undefined).replace(/[;,]\s*$/, '').trim() }));
    return out;
  };

  for (const l of lines) {
    // En-tête de tableau de joueurs (une ou deux équipes côte à côte)
    const hg = headerGroups(l, HEAD);
    if (hg && hg.some((g) => g.cols.some((c) => c.key === 'nom' || c.key === 'prenom'))) {
      groups = hg; evGroup = null; section = section === 'remplacants' || section === 'titulaires' ? section : section === 'players' ? 'players' : 'players';
      if (hg.length >= 2) { layout = 'tableau'; splitX = (hg[0].x1 + hg[1].x0) / 2; }
      else if (layout === 'sequentielle') layout = 'tableau';
      continue;
    }
    // En-tête de tableau d'événements
    const eg = headerGroups(l, EV_HEAD);
    if (eg && eg[0].cols.some((c) => c.key === 'min') && eg[0].cols.some((c) => ['type', 'joueur', 'n'].includes(c.key))) { evGroup = { cols: eg.flatMap((g) => g.cols), x0: eg[0].x0, x1: eg[eg.length - 1].x1 }; groups = null; section = 'evtable'; lastEvent = null; continue; }

    // Titres de section (éventuellement un par équipe sur la même ligne)
    const secs = l.cells.map((c) => ({ c, s: sectionOf(c.text) })).filter((x) => x.s);
    if (secs.length && secs.length >= l.cells.filter((c) => c.text.length > 2).length - (/[:：]/.test(l.text) ? 1 : 0)) {
      const s = secs[0].s!;
      if (s === 'titulaires' || s === 'remplacants') {
        const targets: [Side, boolean][] = [];
        if (splitX == null && seqSide) targets.push([seqSide, s === 'titulaires']);
        else if (secs.length >= 2 && splitX != null) for (const x of secs) { const sd = sideOfX(x.c.x0); if (sd && (x.s === 'titulaires' || x.s === 'remplacants')) targets.push([sd, x.s === 'titulaires']); }
        else targets.push(['home', s === 'titulaires'], ['away', s === 'titulaires']);
        for (const [sd, val] of targets) {
          starterBy[sd] = val;
          // un titre « Remplaçants » explicite : les joueurs déjà lus de cette équipe sont les titulaires
          if (!val) for (const p of teamOf(sd).players) if (p.starter.value == null) p.starter = { value: true, prov: { page: l.page, source: `Listé avant « ${l.text.trim().slice(0, 40)} »`, confidence: 0.9, method: 'deduit' } };
        }
        section = s; evGroup = null; continue;
      }
      section = s; evGroup = null; groups = s === 'fin' ? null : groups; lastEvent = null; secSide = null;
      if (s === 'fin') { seqSide = null; continue; }
      // contenu éventuel après « Buts : … »
      const rest = l.text.replace(/^[^:：]*[:：]/, '').trim();
      if (rest && rest !== l.text && ['buts', 'remplacements', 'avertissements', 'expulsions'].includes(s)) {
        if (splitX != null && l.cells.length > 1) for (const c of l.cells) freeEvent(s, c.text.replace(/^[^:：]*[:：]/, ''), sideOfX(c.x0), l, c.conf);
        else for (const seg of splitByTeam(rest, null)) { freeEvent(s, seg.text, seg.side, l, l.conf); secSide = seg.side ?? secSide; }
      }
      if (layout === 'sequentielle') seqSide = null;
      continue;
    }
    if (section === 'fin') continue;

    // Libellé d'équipe (mise en page séquentielle : « Équipe A : X »)
    const teamHdr = (() => {
      const n = norm(l.text); if (l.cells.length > 2 || /\d/.test(n.replace(/equipe\s*[ab12]/, ''))) return null;
      if (/^(equipe recevante|club recevant|equipe locale|recevant|equipe a|equipe 1)\b/.test(n)) return 'home' as Side;
      if (/^(equipe visiteuse|club visiteur|visiteurs?|equipe b|equipe 2)\b/.test(n)) return 'away' as Side;
      if (l.text.length < 60) { if (home.name.value && teamSimilarity(l.text, home.name.value) >= 0.9) return 'home' as Side; if (away.name.value && teamSimilarity(l.text, away.name.value) >= 0.9) return 'away' as Side; }
      return null;
    })();
    if (teamHdr && splitX == null) { seqSide = teamHdr; starterBy[teamHdr] = null; section = 'players'; groups = groups && groups.length === 1 ? groups : null; continue; }
    if (teamHdr && splitX != null) continue;

    // Entraîneur (par côté)
    if (/\b(entraineur|coach)\b/.test(norm(l.text))) {
      for (const c of l.cells) { const m = c.text.match(/(?:entra[iî]neur|coach)\s*(?:principal)?\s*[:：]\s*(.+)$/i); if (m) { const sd = sideOfX(c.x0) ?? seqSide ?? 'home'; teamOf(sd).coach = fv(m[1].trim(), src(l, c.conf)); } }
      continue;
    }

    // Tableau d'événements
    if (section === 'evtable' && evGroup) {
      const a = assign(l.cells, evGroup); const txt = (k: string) => (a[k] ?? []).map((c) => c.text).join(' ').trim();
      let minute = parseMinute(txt('min')); let approx = false;
      if (minute == null && txt('min')) {
        // confusions OCR fréquentes dans la colonne Minute (« 8s' » → 85, « 627 » → 62', « 55. » → 55) : valeur proposée, signalée à vérifier
        let r = txt('min').replace(/\s+/g, '');
        if (l.method === 'ocr') r = r.replace(/[sS]/g, '5').replace(/[oO]/g, '0').replace(/[lI|]/g, '1').replace(/B/g, '8').replace(/Z/g, '2').replace(/[gq]/g, '9');
        const mm = r.match(/^(\d{1,3})[^\d]{0,2}$/);
        if (mm) { let k = mm[1]; if (k.length === 3 && /[71]$/.test(k) && l.method === 'ocr') k = k.slice(0, 2); if (+k <= 130) { minute = +k; approx = true; } }
      }
      if (minute == null && !txt('min') && !txt('type') && lastEvent) { // cellule renvoyée à la ligne
        const add = l.cells.map((c) => c.text).join(' ');
        if (lastEvent.ev.type.value === 'remplacement') lastEvent.ev.flags.push(`suite:${add}`); else if (lastEvent.ev.name.value) lastEvent.ev.name.value += ' ' + add;
        continue;
      }
      const t = eventType(txt('type') || txt('joueur'));
      if (!t.type) continue;
      const side = teamSideOf(txt('equipe'), home.name.value, away.name.value);
      const confOf = (k: string) => Math.min(...(a[k] ?? [{ conf: l.conf } as Cell]).map((c) => c.conf));
      const prov = (k: string) => src(l, confOf(k));
      const flags = [...t.flags]; if (txt('min') && minute == null) flags.push(`minute_illisible:${txt('min')}`); if (approx) flags.push(`minute_incertaine:${txt('min')}`);
      if (txt('equipe') && !side) flags.push(`equipe_illisible:${txt('equipe')}`);
      let ev: XEvent;
      if (t.type === 'remplacement') {
        const numTxt = txt('n') + ' ' + (txt('entrant') || txt('sortant') ? `${txt('sortant')} ${txt('entrant')}` : '');
        const nums = NUMS_IN(txt('n') || numTxt);
        const who = txt('joueur') || `sortant ${txt('sortant')} entrant ${txt('entrant')}`;
        const roles = subRoles(`${txt('n')} ${who}`.trim());
        const rIn = roles.find((r) => r.role === 'in'), rOut = roles.find((r) => r.role === 'out');
        let out: number | null = nums[0] ?? null, inn: number | null = nums[1] ?? null;
        if (txt('entrant') || txt('sortant')) { out = NUMS_IN(txt('sortant'))[0] ?? out; inn = NUMS_IN(txt('entrant'))[0] ?? inn; }
        else if (rIn && rOut) { if (rIn.at < rOut.at) { inn = nums[0] ?? null; out = nums[1] ?? null; } }
        else flags.push('sens_incertain');
        if (nums.length > 2 || /\d{3,}/.test(txt('n'))) flags.push(`numeros_illisibles:${txt('n')}`);
        ev = addEvent({ type: fv('remplacement', prov('type')), minute: fv(minute, minute == null ? null : prov('min')), side: fv(side, side ? prov('equipe') : null),
          number: fv(out, out == null ? null : prov('n')), name: fv(rOut?.name ?? null, rOut?.name ? prov('joueur') : null), numberIn: fv(inn, inn == null ? null : prov('n')), nameIn: fv(rIn?.name ?? null, rIn?.name ? prov('joueur') : null), flags });
      } else {
        const nums = NUMS_IN(txt('n')); if (nums.length > 1 || /\d{3,}/.test(txt('n'))) flags.push(`numero_illisible:${txt('n')}`);
        const nm = txt('joueur').replace(/\(.*?\)/g, '').trim();
        ev = addEvent({ type: fv(t.type, prov('type')), minute: fv(minute, minute == null ? null : prov('min')), side: fv(side, side ? prov('equipe') : null),
          number: fv(nums.length === 1 ? nums[0] : null, nums.length === 1 ? prov('n') : null), name: fv(nm || null, nm ? prov('joueur') : null), numberIn: none(), nameIn: none(), flags });
      }
      lastEvent = { ev, group: evGroup };
      continue;
    }

    // Sections d'événements en texte libre
    if (section && ['buts', 'remplacements', 'avertissements', 'expulsions', 'evenements'].includes(section)) {
      const kind = section === 'evenements' ? 'auto' : section;
      if (splitX != null && l.cells.length >= 1) {
        // regroupe les cellules de chaque côté
        const bySide: Record<string, { text: string; conf: number }> = {};
        for (const c of l.cells) { const sd = sideOfX(c.x0) ?? 'home'; bySide[sd] = { text: ((bySide[sd]?.text ?? '') + ' ' + c.text).trim(), conf: Math.min(bySide[sd]?.conf ?? 1, c.conf) }; }
        for (const [sd, v] of Object.entries(bySide)) for (const seg of splitByTeam(v.text, sd as Side)) freeEvent(kind, seg.text, seg.side, l, v.conf);
      } else for (const seg of splitByTeam(l.text, secSide ?? seqSide)) { freeEvent(kind, seg.text, seg.side, l, l.conf); secSide = seg.side ?? secSide; }
      continue;
    }

    // Lignes de joueurs : seulement dans une zone de composition (évite de lire l'en-tête comme des joueurs)
    if (!(['titulaires', 'remplacants', 'players'].includes(section ?? '') || seqSide != null)) continue;
    if (groups && groups.length >= 2) {
      groups.forEach((g, gi) => {
        const lo = gi === 0 ? -Infinity : (groups![gi - 1].x1 + g.x0) / 2, hi = gi === groups!.length - 1 ? Infinity : (g.x1 + groups![gi + 1].x0) / 2;
        const cells = l.cells.filter((c) => c.x0 >= Math.min(lo, (splitX ?? lo)) && c.x0 < hi && (gi === 0 ? c.x0 < (splitX ?? hi) : c.x0 >= (splitX ?? lo)));
        if (!cells.length) return;
        const rp = parsePlayerRow(cells, l, g); if (!rp) return;
        const sd: Side = gi === 0 ? leftSide : leftSide === 'home' ? 'away' : 'home';
        pushPlayer(sd, rp, l);
      });
      continue;
    }
    if (groups && groups.length === 1) {
      const rp = parsePlayerRow(l.cells, l, groups[0]); if (rp) pushPlayer(seqSide ?? sideOfX(l.cells[0].x0) ?? 'home', rp, l);
      continue;
    }
    // Sans en-tête : deux joueurs par ligne (colonnes) ou un seul (séquentiel)
    if (splitX != null || twoRecords(l)) {
      const sx = splitX ?? twoRecords(l)!; if (splitX == null) { splitX = sx; layout = 'deux_colonnes'; }
      const left = l.cells.filter((c) => c.x0 < sx), right = l.cells.filter((c) => c.x0 >= sx);
      const a = left.length ? parsePlayerRow(left, l, null) : null, b = right.length ? parsePlayerRow(right, l, null) : null;
      if (a) pushPlayer(leftSide, a, l); if (b) pushPlayer(leftSide === 'home' ? 'away' : 'home', b, l);
      if (layout === 'sequentielle' && (a || b)) layout = 'deux_colonnes';
      continue;
    }
    if (seqSide) { const rp = parsePlayerRow(l.cells, l, null); if (rp) pushPlayer(seqSide, rp, l); }
  }

  function twoRecords(l: Line): number | null {
    // ligne portant deux joueurs : un numéro en début de chaque moitié
    const nums = l.cells.map((c, i) => ({ c, i })).filter(({ c }) => /^\d{1,2}[.)]?(\s|$)/.test(c.text.trim()));
    if (nums.length < 2) return null;
    const second = nums.find(({ c }) => c.x0 > pageWidth * 0.3 && c.x0 > nums[0].c.x0 + 60);
    if (!second) return null;
    const a = parsePlayerRow(l.cells.filter((c) => c.x0 < second.c.x0), l, null), b = parsePlayerRow(l.cells.filter((c) => c.x0 >= second.c.x0), l, null);
    return a && b ? second.c.x0 - 2 : null;
  }
  function pushPlayer(side: Side, rp: RawPlayer, l: Line) {
    const team = teamOf(side);
    const starterKnown = rp.starterHint ?? starterBy[side];
    const p: XPlayer = {
      key: `${side[0]}${team.players.length + 1}`, side, number: rp.number, name: rp.name, license: rp.license, birth: rp.birth, captain: rp.captain,
      starter: starterKnown == null ? none() : fv(starterKnown, src(l, l.conf, rp.starterHint != null ? l.method : 'deduit')), minute_in: rp.minute_in, minute_out: rp.minute_out,
    };
    if (rp.flags.length) (p.name.flags = [...(p.name.flags ?? []), ...rp.flags]);
    team.players.push(p);
  }

  // Titulaires non indiqués : les 11 premiers (déduction signalée)
  for (const t of [home, away]) {
    if (t.players.length && t.players.every((p) => p.starter.value == null)) {
      t.players.forEach((p, i) => { p.starter = { value: i < 11, prov: { page: p.name.prov?.page ?? null, source: 'Aucune section « Titulaires / Remplaçants » : les 11 premiers sont considérés titulaires.', confidence: 0.5, method: 'deduit' } }; });
      warnings.push(`${t.name.value ?? 'Une équipe'} : titulaires non distingués sur la feuille, les 11 premiers ont été retenus (à vérifier).`);
    }
  }

  // Événements déduits des colonnes Entrée/Sortie du tableau des joueurs
  for (const side of ['home', 'away'] as Side[]) {
    const team = teamOf(side);
    const outs = team.players.filter((p) => p.minute_out.value != null && p.starter.value !== false);
    const ins = team.players.filter((p) => p.minute_in.value != null);
    const byMin = new Map<number, { o: XPlayer[]; i: XPlayer[] }>();
    for (const p of outs) (byMin.get(p.minute_out.value!) ?? byMin.set(p.minute_out.value!, { o: [], i: [] }).get(p.minute_out.value!)!).o.push(p);
    for (const p of ins) (byMin.get(p.minute_in.value!) ?? byMin.set(p.minute_in.value!, { o: [], i: [] }).get(p.minute_in.value!)!).i.push(p);
    for (const [min, g] of byMin) {
      const n = Math.max(g.o.length, g.i.length);
      for (let k = 0; k < n; k++) {
        const o = g.o[k], i = g.i[k]; const prov = (o ?? i).minute_out.prov ?? (o ?? i).minute_in.prov;
        const flags = ['deduit_du_tableau']; if (n > 1) flags.push('appariement_incertain'); if (!o || !i) flags.push('remplacement_incomplet');
        addEvent({ type: fv('remplacement', prov && { ...prov, method: 'deduit' }), minute: fv(min, prov), side: fv(side, prov), number: fv(o?.number.value ?? null, o ? prov : null), name: fv(o?.name.value ?? null, o ? prov : null),
          numberIn: fv(i?.number.value ?? null, i ? prov : null), nameIn: fv(i?.name.value ?? null, i ? prov : null), flags }, 'tableau');
      }
    }
  }
  // Rapprochement événements / tableau : doublons fusionnés, contradictions signalées (jamais tranchées en silence)
  const fromTable = events.filter((e) => e.origin === 'tableau');
  for (const d of fromTable) {
    const same = events.find((e) => e.origin === 'evenements' && e.type.value === 'remplacement' && e.side.value === d.side.value && (e.number.value === d.number.value || e.numberIn.value === d.numberIn.value));
    if (!same) continue;
    const agree = (a: any, b: any) => a == null || b == null || a === b;
    if (same.minute.value === d.minute.value && same.number.value === d.number.value && same.numberIn.value === d.numberIn.value) { same.flags.push('confirme_par_tableau'); events.splice(events.indexOf(d), 1); }
    else if (agree(same.minute.value, d.minute.value) && agree(same.number.value, d.number.value) && agree(same.numberIn.value, d.numberIn.value)) {
      same.flags.push('confirme_partiellement_par_tableau');
      // minute illisible dans le tableau des événements mais lisible dans les colonnes Entrée/Sortie : reprise, signalée
      if (same.minute.value == null && d.minute.value != null) { same.minute = fv(d.minute.value, d.minute.prov && { ...d.minute.prov, method: 'deduit' }); same.flags.push('minute_deduite_du_tableau'); }
      events.splice(events.indexOf(d), 1);
    }
    else { same.flags.push(`contradiction_tableau:${d.minute.value ?? '?'}' ${d.number.value ?? '?'}→${d.numberIn.value ?? '?'}`); events.splice(events.indexOf(d), 1); }
  }

  // Numéros ↔ noms dans les événements
  for (const e of events) {
    const team = e.side.value ? teamOf(e.side.value) : null; if (!team) continue;
    const byNum = (n: number | null) => (n == null ? undefined : team.players.find((p) => p.number.value === n));
    const byName = (s: string | null) => (s ? team.players.filter((p) => p.name.value && nameSimilarity(p.name.value, s) >= 0.75) : []);
    for (const [nk, mk] of [['number', 'name'], ['numberIn', 'nameIn']] as const) {
      const num = (e as any)[nk] as F<number>, nm = (e as any)[mk] as F<string>;
      const pn = byNum(num.value), cands = byName(nm.value);
      if (num.value != null && nm.value && pn && cands.length && !cands.includes(pn)) e.flags.push(`${nk === 'number' ? '' : 'entrant_'}numero_nom_discordants:${num.value}/${nm.value}`);
      if (num.value == null && cands.length === 1 && cands[0].number.value != null) { (e as any)[nk] = fv(cands[0].number.value, { ...(nm.prov as Prov), method: 'deduit' }); }
      if (num.value != null && !nm.value && pn) (e as any)[mk] = fv(pn.name.value, { ...(num.prov as Prov), method: 'deduit' });
    }
  }

  if (declared != null && declared > doc.numPages) warnings.push(`La feuille indique ${declared} page(s) mais le fichier n'en contient que ${doc.numPages} : page(s) manquante(s).`);
  return { date, time, season, competition, round, venue, city, referee, officials, home, away, score, halftime, events, layout, pages: { declared, read: doc.pages.length }, warnings };
}
