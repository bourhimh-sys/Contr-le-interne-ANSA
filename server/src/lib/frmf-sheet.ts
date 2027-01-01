// =====================================================================
// Lecture dédiée de la feuille de match électronique de la FRMF (« FRMF — www.frmf.ma | FEUILLE DU MATCH »).
// Mise en page connue (modèle fourni par le club) :
//   page 1 : en-tête (Saison, Catégorie, Date, Heure, Terrain + ville), compétition, journée, noms complets des clubs, score,
//            sigles « ANSA (Senior) » / « CASS (Senior) », « Liste des joueurs convoqués au match » (N°, joueur, licence, Type T/R)
//            sur deux moitiés (recevante à gauche, visiteuse à droite), « Liste des officiels d'équipes » ;
//   page 2 : Changements (N° sortant, sortant, N° entrant, entrant, minute), Buts (N°, joueur, type, minute),
//            Avertis, Expulsés, Blessés, Réserves, « Les officiels du match » (nom, rôle).
// Chaque valeur conserve page, ligne source et confiance. « Rien à signaler » = section vide (pas une donnée manquante).
// =====================================================================
import type { DocText, Line, Cell } from './doctext.js';
import { pageLines } from './doctext.js';
import { norm, nameSimilarity, type Side, type EventType } from './matchsheet.js';
import { fv, src, none, findDate, parseMinute, ocrFixName, type XSheet, type XPlayer, type XEvent, type XTeam, type F } from './sheet-extract.js';

const n = (t: string) => norm(t).replace(/[’']/g, "'").trim();
export function isFrmfSheet(doc: DocText): boolean {
  const all = doc.pages.flatMap((p) => pageLines(p).map((l) => n(l.text))).join('\n');
  return /frmf\s*[—–-]\s*www\.frmf\.ma/.test(all) || (/liste des joueurs convoques au match/.test(all) && /joueurs d'equipe recevante/.test(all));
}

type Section = 'entete' | 'joueurs' | 'officiels_equipes' | 'changements' | 'buts' | 'avertis' | 'expulses' | 'blesses' | 'reserves' | 'officiels_match' | 'signatures' | null;
const SECTION_TITLES: [Section, RegExp][] = [
  ['joueurs', /^liste des joueurs convoques/], ['officiels_equipes', /^liste des officiels d'equipes/], ['changements', /^changements?$/], ['buts', /^buts$/],
  ['avertis', /^joueurs ou officiels d'equipes avertis/], ['expulses', /^joueurs ou officiels d'equipes expulses/], ['blesses', /^joueurs blesses/],
  ['reserves', /^reserves/], ['officiels_match', /^les officiels du match/], ['signatures', /^signatures/],
];
const RIEN = /^(rien a signaler|ras\b|ras —|neant|---)/;
const NUM = /^\d{1,2}$/;
const LIC = /^\d{5,7}[A-Z]\d{2}$/i;
const STAFF_ROLE = /\b(coach|entraineur|infirmier|medecin|kine|responsable|preparateur|delegue|intendant|soigneur|directeur|analyste|equipement|adjoint|manager|officiel)\b/;

export function parseFrmfSheet(doc: DocText): XSheet {
  const warnings: string[] = [];
  const pages = doc.pages.map((p) => ({ p, lines: pageLines(p) }));
  const lines = pages.flatMap((x) => x.lines);
  const mid = (doc.pages[0]?.width ?? 596) / 2;
  let splitX = mid;   // affiné par la position du second « N° » des en-têtes de tableaux
  const sideOf = (c: Cell): Side => (c.x0 < splitX ? 'home' : 'away');
  const cellsOf = (l: Line, side: Side) => l.cells.filter((c) => sideOf(c) === side);
  const P = (l: Line, c?: Cell) => src(l, c?.conf ?? l.conf);

  // ------------------------------------------------ En-tête (libellé à gauche, valeur, libellé arabe à droite)
  const labelValue = (label: RegExp): { v: string; l: Line; c: Cell } | null => {
    for (const l of lines.slice(0, 40)) {
      const i = l.cells.findIndex((c) => label.test(n(c.text)));
      if (i >= 0 && l.cells[i + 1] && !/[؀-ۿ]/.test(l.cells[i + 1].text)) return { v: l.cells[i + 1].text.trim(), l, c: l.cells[i + 1] };
    }
    return null;
  };
  const toF = (r: ReturnType<typeof labelValue>, conv: (v: string) => any = (v) => v) => (r ? fv(conv(r.v), P(r.l, r.c)) : none<any>());
  const season = toF(labelValue(/^saison$/), (v) => (v.match(/20\d{2}\s*[-/]\s*20\d{2}/)?.[0].replace(/\s/g, '').replace('/', '-') ?? null));
  const category = toF(labelValue(/^categorie$/));
  const date = toF(labelValue(/^date$/), findDate);
  const time = toF(labelValue(/^heure$/), (v) => (v.match(/(\d{1,2})\s*[:h]\s*(\d{2})/) ? v.replace(/\s*h\s*/, ':').match(/\d{1,2}:\d{2}/)![0] : null));
  const terrain = labelValue(/^terrain$/);
  const venue = toF(terrain);
  let city = none<string>();
  if (terrain) {
    const below = lines.find((l) => l.page === terrain.l.page && l.top > terrain.l.top && l.top - terrain.l.top < 14 && l.cells.some((c) => /^\(.+\)$/.test(c.text.trim()) && Math.abs(c.x0 - terrain.c.x0) < 60));
    const c = below?.cells.find((x) => /^\(.+\)$/.test(x.text.trim()));
    if (below && c) city = fv(c.text.trim().replace(/^\(|\)$/g, ''), P(below, c));
  }

  // ------------------------------------------------ Compétition, journée, équipes, score (page 1, avant la liste des joueurs)
  const p1 = pages[0]?.lines ?? [];
  const listIdx = p1.findIndex((l) => /^liste des joueurs convoques/.test(n(l.text)));
  const head = p1.slice(0, listIdx > 0 ? listIdx : p1.length);
  const fedIdx = head.findIndex((l) => /federation royale marocaine/.test(n(l.text)));
  const roundIdx = head.findIndex((l) => /^(journee|tour|1\/\d+|finale|demi|quart|huitieme|seizieme|barrage|match)\b/.test(n(l.text)) && l.cells.length === 1);
  let competition = none<string>(), round = none<string>();
  if (roundIdx >= 0) round = fv(head[roundIdx].text.trim(), P(head[roundIdx]));
  const compLine = head.find((l, i) => i > fedIdx && (roundIdx < 0 || i < roundIdx) && l.cells.length === 1 && !/[؀-ۿ]/.test(l.text) && !/^\(|federation/.test(n(l.text)) && l.text.trim().length > 4);
  if (compLine) competition = fv(compLine.text.trim(), P(compLine));
  // noms complets des clubs puis score : deux cellules (gauche / droite) après la journée
  const after = head.slice(Math.max(roundIdx, fedIdx) + 1);
  const twoCells = (l: Line) => l.cells.length === 2 && l.cells[0].x0 < mid && l.cells[1].x0 >= mid;
  const namesLine = after.find((l) => twoCells(l) && !l.cells.some((c) => NUM.test(c.text.trim())) && !/maillot/.test(n(l.text)));
  const scoreLine = namesLine ? after.find((l) => l.top > namesLine.top && twoCells(l) && l.cells.every((c) => NUM.test(c.text.trim()))) : undefined;
  // sigles « ANSA (Senior) » / « CASS (Senior) » : un à gauche, un à droite (éventuellement sur deux lignes légèrement décalées par l'OCR)
  const aliasCells = after.flatMap((l) => l.cells.map((c) => ({ l, c }))).filter(({ c }) => /^[A-Z][A-Z0-9.&-]{1,9}\s*\([^)]+\)$/.test(c.text.trim()));
  const aL = aliasCells.find(({ c }) => c.x0 < mid), aR = aliasCells.find(({ c }) => c.x0 >= mid);
  const home: XTeam = { name: none(), coach: none(), players: [] }, away: XTeam = { name: none(), coach: none(), players: [] };
  if (namesLine) { home.name = fv(namesLine.cells[0].text.trim(), P(namesLine, namesLine.cells[0])); away.name = fv(namesLine.cells[1].text.trim(), P(namesLine, namesLine.cells[1])); }
  const strip = (t: string) => t.replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (aL) home.alias = fv(strip(aL.c.text), P(aL.l, aL.c));
  if (aR) away.alias = fv(strip(aR.c.text), P(aR.l, aR.c));
  if (!home.name.value && home.alias) home.name = home.alias;
  if (!away.name.value && away.alias) away.name = away.alias;
  const score = scoreLine ? fv({ home: +scoreLine.cells[0].text.trim(), away: +scoreLine.cells[1].text.trim() }, P(scoreLine)) : none<{ home: number; away: number }>();
  if (!scoreLine) warnings.push('Score non trouvé sur la feuille (match non joué ou feuille incomplète).');

  // ------------------------------------------------ Parcours des sections
  const events: XEvent[] = []; let evId = 0;
  const officials: XSheet['officials'] = []; let referee = none<string>();
  const staff: NonNullable<XSheet['staff']> = []; const injured: NonNullable<XSheet['injured']> = [];
  let section: Section = 'entete';
  const pendingNames: Record<Side, { name: string; l: Line; c: Cell } | null> = { home: null, away: null };
  const addEvent = (e: Omit<XEvent, 'id' | 'origin' | 'flags'> & { flags?: string[] }) => events.push({ id: `e${++evId}`, origin: 'evenements', flags: e.flags ?? [], ...e } as XEvent);
  const cleanName = (t: string, ocr: boolean) => { let v = t.replace(/\s*\((?:C|G|Cap)\)/gi, '').replace(/\s+/g, ' ').trim(); if (ocr) v = ocrFixName(v).value; return v; };

  // ---------- Colonnes des tableaux, repérées mot par mot sur la ligne d'en-tête (robuste aux en-têtes fusionnés par l'OCR)
  type Key = 'n' | 'name' | 'lic' | 'type' | 'role' | 'min' | 'out' | 'in' | 'n_in';
  interface Col { key: Key; x0: number; x1: number }
  let cols: Record<Side, Col[]> | null = null;
  const headerKey = (w: string, sec: Section): Key | null => {
    const k = n(w).split(/\s+/)[0].replace(/[^a-z°]/g, '');
    if (/^n[°oe]?$/.test(k) || k === 'no') return 'n';
    if (/^joueurs?$|^nom$|^officiel$/.test(k)) return 'name';
    if (/^licences?$/.test(k)) return 'lic';
    if (/^i?types?$/.test(k)) return 'type';
    if (/^roles?$/.test(k)) return 'role';
    if (/^minutes?$/.test(k)) return 'min';
    if (/^sortants?$/.test(k)) return 'out';
    if (/^entrants?$/.test(k)) return 'in';
    void sec; return null;
  };
  const readHeader = (l: Line): Record<Side, Col[]> | null => {
    const ws = l.words.map((w) => ({ w, k: headerKey(w.text, section) }));
    const ns = ws.filter((x) => x.k === 'n');
    if (ns.length < 2 || ws.filter((x) => x.k).length < 4) return null;
    splitX = [...ns].sort((a, b) => Math.abs(a.w.x0 - mid) - Math.abs(b.w.x0 - mid))[0].w.x0 - 3;
    const out: Record<Side, Col[]> = { home: [], away: [] };
    for (const { w, k } of ws) {
      const side: Side = w.x0 < splitX ? 'home' : 'away'; const list = out[side];
      if (k) {
        // second « N° » d'une moitié (tableau des changements) = numéro de l'entrant
        const key: Key = k === 'n' && list.some((c) => c.key === 'n') ? 'n_in' : k;
        list.push({ key, x0: w.x0, x1: w.x1 });
      } else if (list.length) list[list.length - 1].x1 = Math.max(list[list.length - 1].x1, w.x1);   // « Joueurs d'équipe recevante »
    }
    return out;
  };
  /** Répartit les mots d'une moitié de ligne entre les colonnes (centre du mot, frontières à mi-distance des en-têtes). */
  const split = (l: Line, side: Side): Partial<Record<Key, { text: string; conf: number; x0: number }>> | null => {
    const cs = cols![side]; if (!cs.length) return null;
    const ws = l.words.filter((w) => (w.x0 < splitX ? 'home' : 'away') === side);
    if (!ws.length) return null;
    const res: Partial<Record<Key, { text: string; conf: number; x0: number }>> = {};
    for (const w of ws) {
      const cx = (w.x0 + w.x1) / 2;
      let i = cs.findIndex((c, k) => k === cs.length - 1 || cx < (c.x1 + cs[k + 1].x0) / 2);
      if (i < 0) i = cs.length - 1;
      const key = cs[i].key; const cur = res[key];
      res[key] = cur ? { text: `${cur.text} ${w.text}`, conf: Math.min(cur.conf, w.conf), x0: cur.x0 } : { text: w.text, conf: w.conf, x0: w.x0 };
    }
    return res;
  };
  // ---------- Nettoyage des confusions OCR, champ par champ (valeurs signalées « corrigées » quand elles changent)
  const ocr = (l: Line) => l.method === 'ocr';
  const cleanNum = (t?: string): number | null => {
    if (!t) return null;
    const v = t.replace(/[|\[\](){}.,;:'"`_\-–—°\s]/g, '').replace(/[Oo]/g, '0').replace(/[IlT!]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2');
    return /^\d{1,2}$/.test(v) ? +v : null;
  };
  const cleanLic = (t?: string): string | null => {
    if (!t) return null;
    const raw = t.replace(/[\s|\[\](){}.,;:'"`_\-–—]/g, '');
    const m = raw.match(/^([0-9OoIlSB]{5,7})([A-Za-z])([0-9OoIlSB]{2})$/);
    if (!m) return null;
    const d = (x: string) => x.replace(/[Oo]/g, '0').replace(/[Il]/g, '1').replace(/S/g, '5').replace(/B/g, '8');
    return `${d(m[1])}${m[2].toUpperCase() === 'H' || m[2].toLowerCase() === 'm' ? 'M' : m[2].toUpperCase()}${d(m[3])}`;
  };
  const cleanType = (t?: string): boolean | null => {
    if (!t) return null;
    const v = t.toUpperCase().replace(/[^TR]/g, '');
    if (/^T+$/.test(v)) return true; if (/^R+$/.test(v)) return false; return null;
  };
  const cleanMin = (t?: string): number | null => {
    if (!t) return null;
    let v = t.replace(/\s+/g, '').replace(/[|\[\]]/g, '');
    v = v.replace(/[Oo]/g, '0').replace(/[Il]/g, '1').replace(/S/g, '5');
    const m = parseMinute(v) ?? (v.match(/^(\d{1,3})\D{0,2}$/) ? +v.match(/^(\d{1,3})/)![1] : null);
    return m != null && m <= 130 ? m : null;
  };
  const cleanNameTxt = (t: string | undefined, l: Line) => {
    if (!t) return null;
    const v = t.split(' ').map((w) => (ocr(l) ? ocrFixName(w).value : w)).filter((w) => /\p{L}{2}/u.test(w) || /^\(?[CG]\)?$/i.test(w)).join(' ');
    const c = cleanName(v, ocr(l));
    return c.length >= 3 ? c : null;
  };

  const lastTop: Record<Side, number> = { home: -99, away: -99 }, lastPage: Record<Side, number> = { home: 0, away: 0 };
  for (const l of lines) {
    const t = n(l.text);
    if (/^frmf\s*[—–-]/.test(t) || /date de generation du fichier/.test(t)) continue;               // pied de page
    const sec = SECTION_TITLES.find(([, re]) => re.test(t))?.[0];
    if (sec !== undefined && l.cells.length <= 2) { section = sec; cols = null; continue; }
    const hdr = readHeader(l);
    if (hdr) { cols = hdr; continue; }
    if (/^(equipe recevante|officiel)\b/.test(t) && /(equipe visiteuse|role)/.test(t)) continue;
    if (l.cells.length === 2 && l.cells.every((c) => /\((senior|u\d+|.*)\)$/i.test(c.text.trim())) && l.page > 1) continue;   // rappel des équipes en tête de page

    if (section === 'joueurs' && cols) {
      for (const side of ['home', 'away'] as Side[]) {
        const r = split(l, side); if (!r) continue;
        if (RIEN.test(n(Object.values(r).map((x) => x!.text).join(' ')))) continue;
        const name = cleanNameTxt(r.name?.text, l); if (!name) continue;
        const team = side === 'home' ? home : away;
        const num = cleanNum(r.n?.text), lic = cleanLic(r.lic?.text), typ = cleanType(r.type?.text);
        const flags: string[] = [];
        if (r.n && num == null) flags.push(`numero_illisible:${r.n.text}`);
        if (r.n && num != null && r.n.text.trim() !== String(num)) flags.push(`ocr_corrige:numéro ${r.n.text}`);
        if (r.lic && lic && r.lic.text.replace(/\s/g, '') !== lic) flags.push(`ocr_corrige:licence ${r.lic.text}`);
        if (typ == null) flags.push('statut_illisible');
        const raw = r.name!.text;
        const ocrName = ocr(l) ? ocrFixName(raw.replace(/\s*\((?:C|G|Cap)\)/gi, '')) : null;
        if (ocrName?.changed) flags.push(`ocr_corrige:${raw}`);
        const p: XPlayer = {
          key: `${side[0]}${team.players.length + 1}`, side,
          number: fv(num, num == null ? null : { ...P(l), confidence: Math.round((r.n?.conf ?? l.conf) * 100) / 100 }),
          name: fv(name, { ...P(l), confidence: Math.round(r.name!.conf * 100) / 100 }, flags.length ? flags : undefined),
          license: fv(lic, lic ? { ...P(l), confidence: Math.round((r.lic?.conf ?? l.conf) * 100) / 100 } : null), birth: none(),
          starter: fv(typ, typ == null ? null : { ...P(l), confidence: Math.round((r.type?.conf ?? l.conf) * 100) / 100 }),
          captain: /\((C|Cap)\)/i.test(raw), minute_in: none(), minute_out: none(),
        };
        if (/\(G\)/i.test(raw)) (p.name.flags ??= []).push('gardien');
        team.players.push(p);
      }
      continue;
    }

    if (section === 'officiels_equipes') {
      for (const side of ['home', 'away'] as Side[]) for (const c of cellsOf(l, side)) {
        const v = c.text.trim(); const nv = n(v);
        if (LIC.test(v) || cleanLic(v) || !v || !/\p{L}{2}/u.test(v)) continue;
        if (STAFF_ROLE.test(nv)) {
          const who = pendingNames[side];
          staff.push({ side, name: who ? fv(who.name, P(who.l, who.c)) : none(), role: v });
          if (/^coach$|entraineur principal|^entraineur$/.test(nv) && who) (side === 'home' ? home : away).coach = fv(who.name, P(who.l, who.c));
          pendingNames[side] = null;
        } else pendingNames[side] = { name: v, l, c };
      }
      continue;
    }

    if (cols && (section === 'changements' || section === 'buts' || section === 'avertis' || section === 'expulses' || section === 'blesses')) {
      for (const side of ['home', 'away'] as Side[]) {
        const r = split(l, side); if (!r) continue;
        const all = Object.values(r).map((x) => x!.text).join(' ');
        if (RIEN.test(n(all)) || !/\p{L}{2}|\d/u.test(all)) continue;
        const prov = P(l);
        const flags: string[] = [];
        const minute = cleanMin(r.min?.text);
        if (!r.min) flags.push('minute_absente'); else if (minute == null) flags.push(`minute_illisible:${r.min.text}`);
        else if (r.min.text.replace(/['’′"\s]/g, '') !== String(minute)) flags.push(`minute_incertaine:${r.min.text}`);
        const minF = fv(minute, minute == null ? null : { ...prov, confidence: Math.round((r.min?.conf ?? l.conf) * 100) / 100 });
        if (section === 'changements') {
          const outN = cleanNum(r.n?.text), inN = cleanNum(r.n_in?.text);
          const outName = cleanNameTxt(r.out?.text, l), inName = cleanNameTxt(r.in?.text, l);
          if (outN == null || inN == null) flags.push(`numeros_illisibles:${r.n?.text ?? '?'} / ${r.n_in?.text ?? '?'}`);
          if (!outName && !inName && outN == null && inN == null) continue;
          addEvent({ type: fv<EventType>('remplacement', prov), minute: minF, side: fv(side, prov),
            number: fv(outN, outN == null ? null : prov), name: fv(outName, outName ? prov : null), numberIn: fv(inN, inN == null ? null : prov), nameIn: fv(inName, inName ? prov : null), flags });
          continue;
        }
        const num = cleanNum(r.n?.text); const name = cleanNameTxt(r.name?.text, l);
        if (!name && num == null) {
          // ligne de tableau coupée en deux par la lecture : la minute (et le rôle) arrivent seuls sur la ligne suivante
          const prev = [...events].reverse().find((e) => e.side.value === side && e.origin === 'evenements');
          if (prev && prev.minute.value == null && minute != null && Math.abs(l.top - lastTop[side]) < 12 && l.page === lastPage[side]) {
            prev.minute = minF; prev.flags = prev.flags.filter((f) => f !== 'minute_absente'); prev.flags.push('minute_ligne_suivante');
          }
          continue;
        }
        lastTop[side] = l.top; lastPage[side] = l.page;
        const extra = n(`${r.type?.text ?? ''} ${r.role?.text ?? ''}`);
        if (section === 'blesses') { injured.push({ side, number: num, name: name ?? '', minute }); continue; }
        if ((section === 'avertis' || section === 'expulses') && /officiel|entraineur|coach|staff|dirigeant/.test(extra)) {
          warnings.push(`${section === 'avertis' ? 'Avertissement' : 'Expulsion'} d'un officiel d'équipe (${name ?? '?'}) : non compté dans les statistiques des joueurs.`); continue;
        }
        let type: EventType = section === 'avertis' ? 'carton_jaune' : section === 'expulses' ? 'carton_rouge' : 'but';
        if (section === 'buts') {
          if (/penal|penalty|\bpen\b|\bsp\b/.test(extra)) type = 'but_penalty';
          else if (/contre son camp|\bcsc\b/.test(extra)) { type = 'but_csc'; flags.push('csc_equipe_a_verifier'); }
          else if (extra.trim() && !/regulier|normal|tir|tete|coup franc|jeu/.test(extra)) flags.push(`type_but_inconnu:${extra.trim()}`);
        }
        if (section === 'expulses' && /2e|deuxieme|second|double/.test(extra)) flags.push('second_avertissement');
        if (r.n && num == null) flags.push(`numero_illisible:${r.n.text}`);
        addEvent({ type: fv(type, prov), minute: minF, side: fv(side, prov), number: fv(num, num == null ? null : prov), name: fv(name, name ? prov : null), numberIn: none(), nameIn: none(), flags });
      }
      continue;
    }

    if (section === 'officiels_match') {
      if (l.cells.length >= 2) {
        const role = l.cells[l.cells.length - 1].text.trim(), name = l.cells.slice(0, -1).map((c) => c.text).join(' ').trim(); const nr = n(role);
        const f = fv(name, P(l)) as F<string>;
        if (/^arbitre$|arbitre (central|principal)/.test(nr)) referee = f;
        else if (/assistant\s*1|1er assistant/.test(nr)) officials.push({ role: 'Assistant 1', name: f });
        else if (/assistant\s*2|2(e|eme) assistant/.test(nr)) officials.push({ role: 'Assistant 2', name: f });
        else if (/4(e|eme) (arbitre|offici)/.test(nr)) officials.push({ role: '4e arbitre', name: f });
        else if (/commissaire|delegue/.test(nr)) officials.push({ role: 'Commissaire', name: f });
        else officials.push({ role, name: f });
      }
      continue;
    }
  }

  // ------------------------------------------------ Compléments et contrôles propres au format
  const teamOf = (s: Side) => (s === 'home' ? home : away);
  // numéro illisible dans la composition : repris d'un événement qui nomme clairement le joueur (déduction signalée)
  for (const side of ['home', 'away'] as Side[]) for (const p of teamOf(side).players) if (p.number.value == null && p.name.value) {
    const found = new Set<number>();
    for (const e of events) if (e.side.value === side) for (const [nk, mk] of [['number', 'name'], ['numberIn', 'nameIn']] as const) {
      const num = (e as any)[nk].value, nm = (e as any)[mk].value;
      if (num != null && nm && nameSimilarity(nm, p.name.value) >= 0.85 && !teamOf(side).players.some((x) => x !== p && x.number.value === num)) found.add(num);
    }
    if (found.size === 1) { p.number = fv([...found][0], { page: null, source: 'Numéro illisible dans la liste ; repris des changements / buts / cartons', confidence: 0.7, method: 'deduit' }); (p.name.flags ??= []).push('numero_deduit_evenements'); }
  }
  for (const e of events) {
    const side = e.side.value!; const team = teamOf(side);
    const byNum = (num: number | null) => (num == null ? undefined : team.players.find((p) => p.number.value === num));
    // numéro ↔ nom : complète ce qui manque, signale les discordances (jamais corrigées en silence)
    for (const [nk, mk, label] of [['number', 'name', ''], ['numberIn', 'nameIn', 'entrant_']] as const) {
      const num = (e as any)[nk] as F<number>, nm = (e as any)[mk] as F<string>;
      const p = byNum(num.value);
      if (p && nm.value && p.name.value && nameSimilarity(p.name.value, nm.value) < 0.7) {
        // but contre son camp : le joueur appartient peut-être à l'autre équipe
        const other = teamOf(side === 'home' ? 'away' : 'home').players.find((x) => x.number.value === num.value && x.name.value && nameSimilarity(x.name.value, nm.value!) >= 0.7);
        if (e.type.value === 'but_csc' && other) { e.side = fv(side === 'home' ? 'away' : 'home', e.side.prov); e.flags.push('csc_joueur_adverse'); }
        else e.flags.push(`${label}numero_nom_discordants:${num.value}/${nm.value}`);
      }
      if (!p && num.value != null && e.type.value !== 'but_csc') e.flags.push(`${label}numero_absent_de_la_composition:${num.value}`);
      if (num.value == null && nm.value) {
        const cands = team.players.filter((x) => x.name.value && nameSimilarity(x.name.value, nm.value!) >= 0.85);
        if (cands.length === 1 && cands[0].number.value != null) { (e as any)[nk] = fv(cands[0].number.value, { ...(nm.prov as any), method: 'deduit' }); e.flags = e.flags.filter((f) => !f.startsWith('numeros_illisibles')); e.flags.push(`${label}numero_deduit_du_nom`); }
      }
    }
  }
  // minutes d'entrée / sortie déduites des changements (affichage ; le calcul officiel se fait au brouillon)
  for (const e of events) if (e.type.value === 'remplacement' && e.minute.value != null) {
    const team = teamOf(e.side.value!);
    const o = team.players.find((p) => p.number.value === e.number.value), i = team.players.find((p) => p.number.value === e.numberIn.value);
    if (o) o.minute_out = fv(e.minute.value, { ...(e.minute.prov as any), method: 'deduit' });
    if (i) i.minute_in = fv(e.minute.value, { ...(e.minute.prov as any), method: 'deduit' });
  }
  // Statut T/R : la feuille FRMF liste les 11 titulaires en premier. Si la lecture du « Type » est incomplète,
  // le statut est déduit de l'ordre ; tout désaccord avec une valeur lue est signalé (jamais tranché en silence).
  for (const t of [home, away]) {
    if (t.players.length < 11) continue;
    const read = t.players.map((p) => p.starter.value);
    const okOrder = read.every((v, i) => v == null || v === (i < 11));
    const complete = read.every((v) => v != null) && read.filter(Boolean).length === 11;
    if (complete) continue;
    t.players.forEach((p, i) => {
      const byOrder = i < 11;
      if (p.starter.value == null) p.starter = fv(byOrder, { page: p.name.prov?.page ?? null, source: `Type illisible : déduit de l’ordre de la liste (${byOrder ? '11 premiers = titulaires' : 'après les 11 titulaires = remplaçant'})`, confidence: 0.75, method: 'deduit' });
      else if (p.starter.value !== byOrder) (p.name.flags ??= []).push(`statut_contradictoire_ordre:${p.starter.value ? 'T' : 'R'}`);
    });
    if (!okOrder) warnings.push(`${t.alias?.value ?? t.name.value ?? 'Une équipe'} : un statut lu (T/R) ne correspond pas à l’ordre de la liste ; vérifiez les titulaires.`);
  }
  for (const t of [home, away]) {
    const st = t.players.filter((p) => p.starter.value === true).length;
    if (t.players.length && st !== 11) warnings.push(`${t.alias?.value ?? t.name.value ?? 'Une équipe'} : ${st} titulaire(s) indiqué(s) (« T ») au lieu de 11.`);
  }
  // pages déclarées « Page | n » : contrôle des pages manquantes
  const pageNums = lines.map((l) => n(l.text).match(/page\s*\|?\s*(\d+)\s*$/)?.[1]).filter(Boolean).map(Number);
  const maxDeclared = pageNums.length ? Math.max(...pageNums) : null;
  if (!lines.some((l) => /^changements?$/.test(n(l.text)))) warnings.push('Section « Changements » introuvable : la page 2 de la feuille est peut-être manquante.');
  if (score.value && !events.some((e) => e.type.value?.startsWith('but')) && score.value.home + score.value.away > 0) warnings.push('Le score indique des buts mais la section « Buts » n’a pas été lue.');

  return {
    date, time, season, competition, round, venue, city, referee, officials, home, away, score, halftime: none(), events,
    layout: 'frmf', pages: { declared: maxDeclared, read: doc.pages.length }, warnings, category, staff, injured,
  };
}
