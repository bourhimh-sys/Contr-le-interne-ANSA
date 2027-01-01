// =====================================================================
// Lecture d'une feuille de match (texte extrait du PDF) — fonctions pures, testées.
// Les mises en page varient selon la ligue : l'analyse est volontairement tolérante,
// signale ce qu'elle n'a pas trouvé, et tout est vérifié par l'utilisateur avant enregistrement.
// =====================================================================
import type { TextLine } from './pdftext.js';

export type Side = 'home' | 'away';
export interface SheetPlayer { number: number | null; name: string; license: string | null; starter: boolean; captain: boolean }
export interface SheetTeam { name: string | null; players: SheetPlayer[] }
export type EventType = 'but' | 'but_penalty' | 'but_csc' | 'carton_jaune' | 'carton_rouge' | 'remplacement';
export interface SheetEvent { type: EventType; minute: number | null; side: Side | null; number: number | null; name: string | null; numberIn?: number | null; nameIn?: string | null; raw: string; uncertain?: boolean }
export interface ParsedSheet {
  date: string | null; time: string | null; competition: string | null; round: string | null; venue: string | null; referee: string | null;
  home: SheetTeam; away: SheetTeam; score: { home: number; away: number } | null; halftime: { home: number; away: number } | null;
  events: SheetEvent[]; layout: 'deux_colonnes' | 'sequentielle'; found: string[]; missing: string[]; warnings: string[];
}

// ------------------------------------------------------------ Normalisation et similarité des noms
export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’'`]/g, "'").replace(/\s+/g, ' ').trim();
export const nameTokens = (s: string) => norm(s).replace(/[^a-z0-9' -]/g, ' ').split(/[\s-]+/).map((t) => t.replace(/^'+|'+$/g, '')).filter(Boolean);

export function lev(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

const PARTICLES = new Set(['el', 'al', 'ben', 'bin', 'ait', 'ou', 'oul', 'de', 'la', 'le', 'abou', 'bou', 'ibn']);
/** Similarité entre deux noms de personne (0 à 1) : ordre libre, accents ignorés, initiales et petites fautes tolérées. */
export function nameSimilarity(a: string, b: string): number {
  const ta = nameTokens(a), tb = nameTokens(b);
  if (!ta.length || !tb.length) return 0;
  const ja = ta.join(''), jb = tb.join('');
  if (ja === jb) return 1;
  // même nom sans espaces dans un ordre différent (« EL AMRANI Youssef » / « Youssef Elamrani »)
  const sa = [...ta].sort().join(''), sb = [...tb].sort().join('');
  if (sa === sb) return 0.98;
  const used = new Set<number>(); let score = 0;
  const weight = (t: string) => (PARTICLES.has(t) ? 0.3 : 1);
  for (const t of ta) {
    let best = 0, bi = -1;
    tb.forEach((u, i) => {
      if (used.has(i)) return;
      let s = 0;
      if (t === u) s = 1;
      else if (t.length === 1 && u.startsWith(t)) s = 0.8;                       // initiale
      else if (u.length === 1 && t.startsWith(u)) s = 0.8;
      else if (Math.min(t.length, u.length) >= 4 && lev(t, u) <= (Math.max(t.length, u.length) >= 7 ? 2 : 1)) s = 0.85;
      if (s > best) { best = s; bi = i; }
    });
    if (bi >= 0) { used.add(bi); score += best * weight(t); }
  }
  const total = (arr: string[]) => arr.reduce((s, t) => s + weight(t), 0);
  // nom de famille seul (« BOUZID » pour « BOUZID Ayoub ») : tous les mots significatifs du plus court retrouvés à l'identique
  const sig = (arr: string[]) => arr.filter((t) => t.length > 1 && !PARTICLES.has(t));
  const [shortT, longT] = sig(ta).length <= sig(tb).length ? [sig(ta), sig(tb)] : [sig(tb), sig(ta)];
  const subset = shortT.length >= 1 && shortT.every((t) => longT.includes(t)) ? 0.8 : 0;
  // particules collées (« elamrani ») : comparaison des formes sans espaces
  const joined = 1 - lev(ja, jb) / Math.max(ja.length, jb.length);
  return Math.max(Math.round((score / Math.max(total(ta), total(tb))) * 100) / 100, joined >= 0.85 ? Math.round(joined * 90) / 100 : 0, subset);
}

/** Similarité entre deux noms d'équipe (abréviations et mots génériques ignorés). */
const CLUB_WORDS = new Set(['fc', 'club', 'football', 'de', 'du', 'des', 'la', 'le', 'ac', 'as', 'cs', 'us', 'ud', 'jeunesse', 'association', 'sportive', 'sport', 'chabab', 'ittihad', 'wydad', 'raja', 'najah', 'olympique', 'renaissance', 'stade', 'union', 'ud', 'cr', 'ms', 'rs', 'om']);
export function teamSimilarity(a: string, b: string): number {
  const clean = (x: string) => x.replace(/\([^)]*\)/g, ' ');   // « FC X (données fictives) » -> « FC X »
  const ta = nameTokens(clean(a)).filter((t) => t.length > 1), tb = nameTokens(clean(b)).filter((t) => t.length > 1);
  if (!ta.length || !tb.length) return 0;
  if (ta.join(' ') === tb.join(' ')) return 1;
  // nom court entièrement contenu dans le nom long (« Najah Souss » / « Najah Souss Agadir ») ;
  // tous les mots comptent, y compris les génériques, pour ne pas confondre « Najah Souss » et « Hilal Souss »
  const [sh, lo] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const contained = sh.length >= 2 && sh.every((t) => lo.includes(t)) ? 0.85 : 0;
  const sig = (arr: string[]) => { const s = arr.filter((t) => !CLUB_WORDS.has(t)); return s.length ? s : arr; };
  const sa = sig(ta), sb = sig(tb);
  let hit = 0;
  for (const t of sa) if (sb.some((u) => u === t || (Math.min(t.length, u.length) >= 5 && lev(t, u) <= 1))) hit++;
  const sigScore = hit / Math.max(sa.length, sb.length);
  // sigle (« HUSA » pour « Hassania Union Sport Agadir »)
  const acr = (arr: string[]) => arr.map((t) => t[0]).join('');
  const acrScore = (ta.length === 1 && ta[0].length >= 2 && acr(tb) === ta[0]) || (tb.length === 1 && tb[0].length >= 2 && acr(ta) === tb[0]) ? 0.9 : 0;
  return Math.max(sigScore, acrScore, contained);
}

// ------------------------------------------------------------ Expressions
const MONTHS: Record<string, number> = { janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12 };
function findDate(text: string): string | null {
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
const LABEL = (words: string) => new RegExp(`(?:^|\\s|\\|)(?:${words})\\s*(?:n°|no)?\\s*[:：]\\s*(.+?)\\s*(?=$|\\s{2,}|\\s+(?:date|heure|stade|terrain|lieu|arbitre|journee|competition|categorie|saison|score|resultat|mi-temps|equipe(?:\\s+\\w+)?|club(?:\\s+\\w+)?)\\s*[:：])`, 'i');
function labelled(lines: string[], words: string): string | null {
  const re = LABEL(words);
  for (const l of lines) { const m = norm(l).match(re); if (m) { const start = norm(l).indexOf(m[1]); return l.slice(start, start + m[1].length).trim() || null; } }
  return null;
}
/** Valeur après un libellé, cherchée d'abord dans chaque moitié de ligne (formulaires en deux colonnes). */
function labelledLines(lines: TextLine[], mid: number, words: string): string | null {
  const segs: string[] = [];
  for (const l of lines) {
    const left = l.items.filter((i) => i.x < mid).map((i) => i.s).join(' ').replace(/\s+/g, ' ').trim();
    const right = l.items.filter((i) => i.x >= mid).map((i) => i.s).join(' ').replace(/\s+/g, ' ').trim();
    if (left && right) segs.push(left, right);
  }
  return labelled(segs, words) ?? labelled(lines.map((l) => l.text), words);
}
const SCORE_RE = /(\d{1,2})\s*[-–:]\s*(\d{1,2})/;
const STAFF_RE = /\b(entraineur|entraîneur|coach|adjoint|preparateur|medecin|docteur|kine|soigneur|dirigeant|delegue|intendant|responsable|staff|officiel|arbitre|commissaire|observateur|signature|visa)\b/i;
const SECTION = {
  starters: /\b(titulaires?|onze de depart|11 de depart|equipe de depart|joueurs titulaires)\b/,
  subs: /\b(remplacants?|substituts?|reservistes?|suppleants?|banc)\b/,
  goals: /^(?:\W*)(buts?|buteurs?|realisations?)\b/,
  subsEvents: /^(?:\W*)(remplacements?|changements?)\b/,
  yellow: /^(?:\W*)(avertissements?|cartons? jaunes?)\b/,
  red: /^(?:\W*)(expulsions?|cartons? rouges?)\b/,
  end: /^(?:\W*)(observations?|reserves?|incidents?|rapport|officiels?|arbitres?|signatures?|staff technique|encadrement)\b/,
};
const PLAYER_RE = /^\s*(?:n[°o]\s*)?(\d{1,2})\s*[.)\-–:]?\s+([A-Za-zÀ-ÿ'’][A-Za-zÀ-ÿ'’.\- ]{2,}?)(?:\s+((?:[A-Z]{0,4}[-/]?)?\d{4,}[\w/-]*))?\s*(\((?:c|cap)\)|\bcap(?:itaine)?\.?\b|\[c\])?\s*$/i;
const PLAYER_NO_NUM_RE = /^\s*([A-ZÀ-Ý][A-Za-zÀ-ÿ'’.\- ]{3,}?)(?:\s+((?:[A-Z]{0,4}[-/]?)?\d{4,}[\w/-]*))\s*$/;

function parsePlayer(seg: string): SheetPlayer | null {
  let s = seg.replace(/\s+/g, ' ').trim();
  if (!s || STAFF_RE.test(norm(s))) return null;
  const CAP = /\s*(\((?:c|cap)\)|\[c\]|\bcap(?:itaine)?\.?(?=\s|$))\s*/i;
  const isCap = CAP.test(s); s = s.replace(CAP, ' ').replace(/\s+/g, ' ').trim();
  let m = s.match(PLAYER_RE);
  if (m) {
    const name = m[2].replace(/\s+/g, ' ').replace(/[.\-\s]+$/, '').trim();
    if (nameTokens(name).filter((t) => t.length > 1).length < 1 || /^(min|minute|but|cj|cr)$/i.test(name)) return null;
    return { number: +m[1], name, license: m[3] ?? null, starter: true, captain: isCap || !!m[4] };
  }
  m = s.match(PLAYER_NO_NUM_RE);
  if (m) return { number: null, name: m[1].trim(), license: m[2] ?? null, starter: true, captain: isCap };
  return null;
}

/** Minute (« 23' », « 23e », « 23ème », « 45+2 », « min 23 ») ; numéro de maillot (« n°9 », « #9 », « (9) »). */
function parseEventText(raw: string) {
  const t = raw.replace(/\s+/g, ' ');
  let minute: number | null = null;
  const mm = t.match(/(\d{1,3})\s*(?:\+\s*(\d{1,2}))?\s*(?:'|’|′|min\b|mn\b|e\b|eme\b|ème\b|è\b)/i) || t.match(/\bmin(?:ute)?\.?\s*(\d{1,3})/i);
  if (mm) minute = Math.min(150, +mm[1] + (mm[2] ? +mm[2] : 0));
  let nums = [...t.matchAll(/(?:n[°o]\s*|#|\bmaillot\s*)(\d{1,2})\b|\((\d{1,2})\)/gi)].map((x) => +(x[1] ?? x[2]));
  if (!nums.length) {
    const bare = t.replace(/(\d{1,3})\s*(\+\s*\d{1,2})?\s*('|’|′|min\b|mn\b|e\b|eme\b|ème\b|è\b)/gi, ' ').replace(/\bmin(?:ute)?\.?\s*\d{1,3}/gi, ' ');
    nums = [...bare.matchAll(/(?:^|[\s(])(\d{1,2})(?=$|[\s),])/g)].map((x) => +x[1]);
  }
  const name = t.replace(/(\d{1,3})\s*(\+\s*\d{1,2})?\s*('|’|′|min\b|mn\b|e\b|eme\b|ème\b|è\b)/gi, ' ').replace(/(n[°o]|#)\s*\d{1,2}|\(\d{1,2}\)/gi, ' ')
    .replace(/\b(but|buts|penalty|pen|sp|csc|contre son camp|avertissement|carton|jaune|rouge|expulsion|remplacement|entrant|sortant|entree|sortie|par|pour|min|minute)\b/gi, ' ')
    .replace(/[^A-Za-zÀ-ÿ'’ .-]/g, ' ').replace(/\s+/g, ' ').trim();
  return { minute, nums, name: name.length >= 3 ? name : null };
}

// ------------------------------------------------------------ Analyse principale
export function parseSheet(lines: TextLine[], pageWidth: number): ParsedSheet {
  const texts = lines.map((l) => l.text);
  const all = texts.join('\n');
  const found: string[] = []; const missing: string[] = []; const warnings: string[] = [];
  const mid = pageWidth / 2;

  // -------- En-tête
  const dateLine = texts.find((t) => /\bdate\b/i.test(norm(t)) && findDate(t)) ?? texts.find((t) => findDate(t));
  const date = dateLine ? findDate(dateLine) : null;
  const tm = norm(all).match(/(?:heure|coup d'envoi)[^\d]{0,12}(\d{1,2})\s*[h:]\s*(\d{2})/);
  const time = tm ? `${tm[1].padStart(2, '0')}:${tm[2]}` : null;
  let competition = labelledLines(lines, mid, 'competition|championnat|epreuve|division|tournoi');
  if (!competition) {
    const l = texts.slice(0, 15).find((t) => { const n = norm(t); return /\b(championnat|coupe|division|botola|tournoi|excellence|honneur)\b/.test(n) && !/^(ligue|federation|frmf)\b/.test(n) && !/feuille de match/.test(n); });
    competition = l ?? null;
  }
  if (competition) competition = competition
    .replace(/\s*[-–,(]?\s*(?:journ[ée]e|j\.)\s*(?:n°\s*)?\d{1,2}.*$/i, '')
    .replace(/\s*[-–,(]?\s*(?:\d{1,2}\s*(?:e|ème|eme|ère|ere)\s+journ[ée]e|1\/(?:2|4|8|16|32)(?:\s*de\s*finale)?|finale|demi-finale|quarts? de finale|huitièmes? de finale|seizièmes? de finale|\d{1,2}\s*(?:e|ème|er)\s+tour).*$/i, '')
    .replace(/\s*[-–]\s*$/, '').trim() || null;
  const roundM = norm(all).match(/\b(?:journee|journ\.)\s*(?:n°|no)?\s*[:]?\s*(\d{1,2})\b/) || norm(all).match(/\b(\d{1,2})\s*(?:e|eme|ere)\s+journee\b/) || norm(all).match(/\b(1\/(?:2|4|8|16|32)|finale|demi-finale|quart de finale|huitieme de finale|seizieme de finale|(?:\d{1,2})(?:e|eme|er) tour)\b/);
  const round = roundM ? (/^\d+$/.test(roundM[1]) ? `Journée ${roundM[1]}` : roundM[1]) : null;
  const venue = labelledLines(lines, mid, 'stade|terrain|lieu|enceinte');
  const referee = labelledLines(lines, mid, 'arbitre(?: central| principal)?');

  // -------- Équipes
  let homeName = labelledLines(lines, mid, "equipe recevante|club recevant|equipe locale|recevant|locale|domicile|equipe a|club a|equipe 1");
  let awayName = labelledLines(lines, mid, 'equipe visiteuse|club visiteur|visiteurs?|visiteuse|exterieur|equipe b|club b|equipe 2');
  let score: { home: number; away: number } | null = null;
  const scoreLabel = texts.find((t) => /\b(score|resultat)( final| du match| fin de match)?\b/i.test(norm(t)) && SCORE_RE.test(t.replace(/\d{1,2}[/.]\d{1,2}[/.]\d{2,4}/g, '')));
  if (scoreLabel) { const after = scoreLabel.slice(norm(scoreLabel).search(/score|resultat/)); const m = after.match(SCORE_RE); if (m) score = { home: +m[1], away: +m[2] }; }
  // « Équipe A  2 - 1  Équipe B » ou « Équipe A contre Équipe B »
  for (const t of texts) {
    if (homeName && awayName && score) break;
    const clean = t.replace(/\d{1,2}[/.]\d{1,2}[/.]\d{2,4}/g, '').replace(/\d{1,2}\s*h\s*\d{2}/gi, '');
    let m = clean.match(/^([A-Za-zÀ-ÿ'’.\- ]{3,}?)\s+(\d{1,2})\s*[-–:]\s*(\d{1,2})\s+([A-Za-zÀ-ÿ'’.\- ]{3,})$/);
    if (m && !/(score|resultat|mi-temps|mi temps)/i.test(norm(m[1]))) { homeName ??= m[1].trim(); awayName ??= m[4].trim(); score ??= { home: +m[2], away: +m[3] }; continue; }
    m = clean.match(/^([A-Za-zÀ-ÿ'’.\- ]{3,}?)\s+(?:vs\.?|contre|c\/|x|—|–|\/)\s+([A-Za-zÀ-ÿ'’.\- ]{3,})$/i);
    if (m && !homeName && !awayName) { homeName = m[1].trim(); awayName = m[2].trim(); }
  }
  const htLine = texts.find((t) => /(mi-temps|mi temps|1ere periode|premiere periode)/i.test(norm(t)) && SCORE_RE.test(t));
  let halftime: { home: number; away: number } | null = null;
  if (htLine) { const after = htLine.slice(norm(htLine).search(/mi-temps|mi temps|periode/)); const m = after.match(SCORE_RE); if (m) halftime = { home: +m[1], away: +m[2] }; }

  // -------- Mise en page : deux colonnes si plusieurs lignes portent un joueur de chaque côté
  const halves = (l: TextLine) => ({ left: l.items.filter((i) => i.x < mid).map((i) => i.s).join(' ').trim(), right: l.items.filter((i) => i.x >= mid).map((i) => i.s).join(' ').trim() });
  const twoColRows = lines.filter((l) => { const h = halves(l); return parsePlayer(h.left) && parsePlayer(h.right); }).length;
  const layout: ParsedSheet['layout'] = twoColRows >= 4 ? 'deux_colonnes' : 'sequentielle';
  const home: SheetTeam = { name: homeName, players: [] }; const away: SheetTeam = { name: awayName, players: [] };
  const events: SheetEvent[] = [];

  // Découpe « Équipe A : … ; Équipe B : … » en segments rattachés à chaque équipe
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const splitByTeam = (text: string, fallback: Side | null): { side: Side | null; text: string }[] => {
    const marks: { i: number; len: number; side: Side }[] = [];
    for (const [side, name] of [['home', homeName], ['away', awayName]] as [Side, string | null][]) {
      if (!name) continue;
      const g = new RegExp(`${esc(name)}\\s*[:：]`, 'gi'); let m: RegExpExecArray | null;
      while ((m = g.exec(text))) marks.push({ i: m.index, len: m[0].length, side });
    }
    if (!marks.length) return [{ side: fallback, text }];
    marks.sort((a, b) => a.i - b.i);
    const out: { side: Side | null; text: string }[] = [];
    const head = text.slice(0, marks[0].i).replace(/[;,]\s*$/, '').trim();
    if (head) out.push({ side: fallback, text: head });
    marks.forEach((mk, k) => out.push({ side: mk.side, text: text.slice(mk.i + mk.len, k + 1 < marks.length ? marks[k + 1].i : undefined).replace(/[;,]\s*$/, '').trim() }));
    return out;
  };

  type Mode = 'none' | 'players' | 'goals' | 'subsEvents' | 'yellow' | 'red' | 'end';
  let mode: Mode = 'none'; let starterSection: boolean | null = null; let seqSide: Side | null = null;
  const sectionOf = (t: string): { mode?: Mode; starter?: boolean } | null => {
    const n = norm(t);
    if (SECTION.goals.test(n)) return { mode: 'goals' };
    if (SECTION.subsEvents.test(n)) return { mode: 'subsEvents' };
    if (SECTION.yellow.test(n)) return { mode: 'yellow' };
    if (SECTION.red.test(n)) return { mode: 'red' };
    if (SECTION.end.test(n)) return { mode: 'end' };
    if (SECTION.starters.test(n)) return { mode: 'players', starter: true };
    if (SECTION.subs.test(n) && n.length < 60) return { mode: 'players', starter: false };
    return null;
  };
  const isTeamHeader = (t: string): Side | null => {
    const n = norm(t);
    if (/^(equipe recevante|club recevant|equipe locale|recevant|equipe a|equipe 1)\b/.test(n)) return 'home';
    if (/^(equipe visiteuse|club visiteur|visiteurs?|equipe b|equipe 2)\b/.test(n)) return 'away';
    if (t.length < 60 && !/\d/.test(t)) {
      if (homeName && teamSimilarity(t, homeName) >= 0.9) return 'home';
      if (awayName && teamSimilarity(t, awayName) >= 0.9) return 'away';
    }
    return null;
  };
  const addEvent = (kind: Mode, raw: string, side: Side | null) => {
    if (!raw.trim()) return;
    const n = norm(raw);
    if (kind === 'goals') {
      const parts = raw.split(/[;,](?![^()]*\))/).map((x) => x.trim()).filter(Boolean);
      for (const p of parts) {
        const e = parseEventText(p); if (e.minute == null && !e.nums.length && !e.name) continue;
        const pn = norm(p);
        events.push({ type: /\b(csc|contre son camp)\b/.test(pn) ? 'but_csc' : /\b(penalty|pen|sp|p\.)\b/.test(pn) ? 'but_penalty' : 'but', minute: e.minute, side, number: e.nums[0] ?? null, name: e.name, raw: p });
      }
    } else if (kind === 'yellow' || kind === 'red') {
      const e = parseEventText(raw); if (e.minute == null && !e.nums.length && !e.name) return;
      events.push({ type: kind === 'yellow' ? 'carton_jaune' : 'carton_rouge', minute: e.minute, side, number: e.nums[0] ?? null, name: e.name, raw });
    } else if (kind === 'subsEvents') {
      const e = parseEventText(raw);
      let nums = e.nums;
      if (nums.length < 2) nums = [...raw.replace(/(\d{1,3})\s*(\+\s*\d{1,2})?\s*('|’|′|min\b|mn\b|e\b|eme\b|ème\b)/gi, ' ').matchAll(/\b(\d{1,2})\b/g)].map((x) => +x[1]);
      if (nums.length < 2) return;
      // sens : mots-clés « entrant / sortant » ; à défaut « 7 → 14 » ou « 7 par 14 » = sortant puis entrant
      let out = nums[0], inn = nums[1], uncertain = false;
      const iE = n.search(/\b(entrant|entree|in)\b/), iS = n.search(/\b(sortant|sortie|out)\b/);
      if (iE >= 0 && iS >= 0) { if (iE < iS) { inn = nums[0]; out = nums[1]; } }
      else if (/\b(remplace|remplacant)\b/.test(n)) { inn = nums[0]; out = nums[1]; }
      else if (!/(→|->|>|\bpar\b)/.test(raw)) uncertain = true;
      events.push({ type: 'remplacement', minute: e.minute, side, number: out, name: null, numberIn: inn, nameIn: null, raw, uncertain });
    }
  };

  for (const l of lines) {
    const t = l.text;
    const sec = sectionOf(t);
    if (sec) {
      mode = sec.mode!; if (sec.starter !== undefined) starterSection = sec.starter;
      if (layout === 'sequentielle' && mode !== 'players') seqSide = null;
      // une ligne d'en-tête peut contenir aussi un contenu (« Buts : 9 (23') ; 10 (78') »)
      const rest = t.replace(/^[^:：]*[:：]/, '').trim();
      if (rest && rest !== t && ['goals', 'yellow', 'red', 'subsEvents'].includes(mode)) {
        if (layout === 'deux_colonnes') { const h = halves(l); addEvent(mode, h.left.replace(/^[^:：]*[:：]/, ''), 'home'); addEvent(mode, h.right.replace(/^[^:：]*[:：]/, ''), 'away'); }
        else for (const seg of splitByTeam(rest, seqSide)) addEvent(mode, seg.text, seg.side);
      }
      continue;
    }
    const header = isTeamHeader(t);
    if (header && layout === 'sequentielle') { seqSide = header; if (mode === 'none' || mode === 'end') mode = 'players'; if (starterSection === false && mode === 'players') starterSection = null; continue; }
    if (mode === 'end') continue;

    if (layout === 'deux_colonnes') {
      const h = halves(l);
      if (mode === 'players' || mode === 'none') {
        const a = parsePlayer(h.left), b = parsePlayer(h.right);
        if (a || b) { mode = 'players'; if (a) home.players.push({ ...a, starter: starterSection ?? true }); if (b) away.players.push({ ...b, starter: starterSection ?? true }); }
      } else { addEvent(mode, h.left, 'home'); addEvent(mode, h.right, 'away'); }
    } else {
      if (mode === 'players' || mode === 'none') {
        const p = parsePlayer(t);
        if (p && seqSide) { mode = 'players'; (seqSide === 'home' ? home : away).players.push({ ...p, starter: starterSection ?? true }); }
      } else {
        // côté indiqué par le nom d'équipe en début de ligne (« FC X : 9 (23') »)
        const segs = splitByTeam(t, seqSide);
        if (segs.length === 1 && segs[0].side === seqSide) {
          // libellé d'équipe approchant (« FC X : … ») non identique au nom lu
          const m = t.match(/^([^:：]{3,60})[:：]\s*(.+)$/);
          const side = m ? (homeName && teamSimilarity(m[1], homeName) >= 0.7 ? 'home' : awayName && teamSimilarity(m[1], awayName) >= 0.7 ? 'away' : null) : null;
          if (m && side) { addEvent(mode, m[2], side); continue; }
        }
        for (const seg of segs) addEvent(mode, seg.text, seg.side);
      }
    }
  }

  // Sans section « remplaçants » : les 11 premiers sont titulaires
  for (const team of [home, away]) {
    if (team.players.length > 11 && team.players.every((p) => p.starter)) team.players.forEach((p, i) => (p.starter = i < 11));
    const nums = team.players.map((p) => p.number).filter((n) => n != null);
    if (new Set(nums).size !== nums.length) warnings.push(`Numéros de maillot en double dans la liste de ${team.name ?? 'une équipe'} : vérifier la lecture.`);
  }
  // Numéros des événements -> noms des joueurs
  for (const e of events) {
    const team = e.side === 'home' ? home : e.side === 'away' ? away : null;
    if (!team) continue;
    if (e.number != null && !e.name) e.name = team.players.find((p) => p.number === e.number)?.name ?? null;
    if (e.number == null && e.name) { const p = team.players.find((x) => nameSimilarity(x.name, e.name!) >= 0.75); if (p) e.number = p.number; }
    if (e.type === 'remplacement' && e.numberIn != null) e.nameIn = team.players.find((p) => p.number === e.numberIn)?.name ?? null;
  }
  // Score déduit des buts si absent
  if (!score && events.some((e) => e.type.startsWith('but'))) {
    const g = (side: Side) => events.filter((e) => e.type.startsWith('but') && ((e.type !== 'but_csc' && e.side === side) || (e.type === 'but_csc' && e.side !== side && e.side != null))).length;
    score = { home: g('home'), away: g('away') }; warnings.push('Score déduit de la liste des buts : à confirmer.');
  }

  const check = (label: string, v: any) => (v ? found : missing).push(label);
  check('date', date); check('compétition', competition); check('équipe recevante', homeName); check('équipe visiteuse', awayName); check('score', score);
  check('joueurs', home.players.length + away.players.length >= 11);
  if (events.some((e) => e.uncertain)) warnings.push('Sens de certains remplacements non indiqué sur la feuille (sortant / entrant) : à vérifier.');
  if (events.some((e) => e.side == null)) warnings.push("Équipe non identifiée pour certains événements : à attribuer.");
  return { date, time, competition, round, venue, referee, home, away, score, halftime, events, layout, found, missing, warnings };
}

// ------------------------------------------------------------ Rapprochement avec le club
export interface RosterPlayer { id: number; full_name: string; license_number?: string | null }
export interface PlayerMatch { player_id: number | null; score: number; method: 'licence' | 'alias' | 'nom' | 'aucun'; candidates: { id: number; full_name: string; score: number }[] }

export function matchPlayer(p: { name: string; license: string | null }, roster: RosterPlayer[], aliases: Map<string, number>): PlayerMatch {
  if (p.license) { const r = roster.find((x) => x.license_number && norm(x.license_number) === norm(p.license!)); if (r) return { player_id: r.id, score: 1, method: 'licence', candidates: [] }; }
  const a = aliases.get(norm(p.name)); if (a && roster.some((r) => r.id === a)) return { player_id: a, score: 1, method: 'alias', candidates: [] };
  const scored = roster.map((r) => ({ id: r.id, full_name: r.full_name, score: nameSimilarity(p.name, r.full_name) })).filter((x) => x.score >= 0.45).sort((x, y) => y.score - x.score);
  const best = scored[0];
  // attribution automatique seulement si le meilleur candidat est net et sans concurrent proche
  if (best && best.score >= 0.75 && !(scored[1] && scored[1].score >= best.score - 0.05)) return { player_id: best.id, score: best.score, method: 'nom', candidates: scored.slice(0, 5) };
  return { player_id: null, score: best?.score ?? 0, method: 'aucun', candidates: scored.slice(0, 5) };
}

export function identifyClubSide(sheet: ParsedSheet, clubNames: string[]): { side: Side | null; score: number } {
  let best: { side: Side | null; score: number } = { side: null, score: 0 };
  for (const side of ['home', 'away'] as Side[]) {
    const n = sheet[side].name; if (!n) continue;
    for (const c of clubNames) { const s = teamSimilarity(n, c); if (s > best.score) best = { side, score: s }; }
  }
  return best.score >= 0.6 ? best : { side: null, score: best.score };
}

/** Minutes jouées : titulaire de 0 à sa sortie (remplacement ou carton rouge), remplaçant de son entrée à sa sortie ou à la fin. */
export function computeMinutes(players: { number: number | null; starter: boolean }[], events: { type: EventType; minute: number | null; number: number | null; numberIn?: number | null }[], duration: number) {
  return players.map((p) => {
    const subOut = events.find((e) => e.type === 'remplacement' && p.number != null && e.number === p.number);
    const subIn = events.find((e) => e.type === 'remplacement' && p.number != null && e.numberIn === p.number);
    const red = events.find((e) => e.type === 'carton_rouge' && p.number != null && e.number === p.number);
    let minute_in: number | null = p.starter ? 0 : subIn ? subIn.minute ?? null : null;
    if (!p.starter && !subIn) return { minute_in: null, minute_out: null, minutes: 0, entered: false };
    let minute_out = Math.min(subOut?.minute ?? duration, red?.minute ?? duration, duration);
    if (minute_in == null) return { minute_in: null, minute_out: null, minutes: null as number | null, entered: true }; // entrée sans minute : à compléter
    minute_in = Math.min(minute_in, duration);
    return { minute_in, minute_out, minutes: Math.max(0, minute_out - minute_in), entered: true };
  });
}
