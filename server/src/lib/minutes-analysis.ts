// =====================================================================
// Analyse des comptes rendus de réunion (français) — moteur à règles, explicable et sans génération de texte.
// Chaque élément extrait conserve le passage exact et la page dont il provient.
// Principes : une proposition, une hypothèse ou une discussion n'est jamais classée comme décision ;
// un responsable ou une échéance ne sont retenus que s'ils sont écrits explicitement ;
// aucun montant, date ou citation n'est fabriqué ; tout reste « proposé » jusqu'à validation humaine.
// =====================================================================
import { norm } from './matchsheet.js';

export interface PageText { page: number | null; text: string }
export interface Unit { page: number | null; position: number; text: string }
export interface MetaProv { value: any; page: number | null; passage: string }
export interface Extracted {
  kind: 'decision' | 'action' | 'probleme' | 'risque' | 'proposition'; text: string; source_passage: string; page: number | null; position: number;
  confidence: number; nature: 'fait' | 'synthese' | 'interpretation'; status: string | null; responsible: string | null; due_date: string | null; due_text: string | null;
  amount_cents: number | null; financial_impact: boolean; needs_committee: boolean; theme: string | null; cues: string[];
}
export interface Analysis {
  meta: { title: MetaProv | null; meeting_type: MetaProv | null; meeting_date: MetaProv | null; participants: MetaProv | null; author: MetaProv | null; service: MetaProv | null };
  units: Unit[]; items: Extracted[]; summary: { label: string; points: { kind: string; text: string; page: number | null }[]; counts: Record<string, number> };
  keywords: string[]; themes: string[]; warnings: string[];
}

const MONTHS: Record<string, number> = { janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12 };
export function dateIn(text: string): { iso: string; raw: string } | null {
  let m = text.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/);
  if (m && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31) return { iso: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, raw: m[0] };
  const n = norm(text);
  m = n.match(/\b(\d{1,2})(?:er)?\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\s+(\d{4})\b/);
  if (m) return { iso: `${m[3]}-${String(MONTHS[m[2]]).padStart(2, '0')}-${m[1].padStart(2, '0')}`, raw: m[0] };
  return null;
}

// ------------------------------------------------------------ Découpage en unités (phrases / puces) avec page
const ABBR = /\b(M|Mme|Mlle|MM|Mr|Dr|Pr|art|Art|n°|St|cf|p|etc)\./g;
const HEADING = /^(\d{1,2}|[IVX]{1,4})[.)-]\s+[^.!?]{2,70}$/;
export function toUnits(pages: PageText[]): Unit[] {
  const out: Unit[] = []; let pos = 0;
  for (const p of pages) {
    // les abréviations (« M. », « Mme. ») ne terminent pas une phrase
    const lines = p.text.replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim().replace(ABBR, '$1\u2024'));
    const paras: string[] = []; let cur = '';
    for (const l of lines) {
      if (!l) { if (cur) paras.push(cur); cur = ''; continue; }
      if (HEADING.test(l) || (l.length <= 60 && /^[A-ZÉÈÀ0-9][^.!?]*:?$/.test(l) && l === l.toUpperCase())) { if (cur) paras.push(cur); paras.push(l); cur = ''; continue; }   // titre de section : unité à part
      const starts = /^([-•*–▪●]|\d{1,2}[.)]\s|[a-z][)]\s|[A-ZÉÈ][\p{L} ]{2,40}\s?:)/u.test(l);
      if (starts && cur) { paras.push(cur); cur = l; } else cur = cur ? `${cur} ${l}` : l;
      if (/[.!?;]$/.test(l)) { paras.push(cur); cur = ''; }
    }
    if (cur) paras.push(cur);
    for (const para of paras) {
      const sents = para.split(/(?<=[.!?])\s+(?=[A-ZÉÈÀÂÎÔ«"])/u).map((s) => s.replace(/\u2024/g, '.').trim()).filter((s) => s.length > 1);
      for (const s of sents) out.push({ page: p.page, position: pos++, text: s });
    }
  }
  return out;
}
const isHeading = (t: string) => HEADING.test(t) || (t.length <= 60 && !/[.!?]$/.test(t) && t === t.toUpperCase() && /\p{L}/u.test(t));

// ------------------------------------------------------------ Vocabulaire
const DECISION = [
  /\b(le|la|les) (comite|bureau|conseil|assemblee|direction|commission|president)\b[^.]{0,60}\b(decide|decident|a decide|ont decide|valide|a valide|approuve|a approuve|adopte|a adopte|entérine|enterine|arrete|accorde|autorise|retient|a retenu|fixe|a fixe|acte)\b/,
  /\b(il|il a) (a )?ete decide\b|\best decide\b|\bdecision (est )?prise\b|\bdecide(nt)? de\b|\ba decide\b|\bont decide\b/,
  /\b(adopte|adoptee|approuve|approuvee|valide|validee|entérine|ratifie|ratifiee)e?s? (a l'unanimite|a la majorite|par \d+ voix)\b/,
  /\ba l'unanimite\b|\ba la majorite\b|\bpar \d+ voix (pour|contre)\b/,
  /\b(est|sont) (adopte|adoptee|adoptes|approuve|approuvee|approuves|valide|validee|valides|accorde|accordee|autorise|autorisee|retenu|retenue|reconduit|reconduite)e?s?\b/,
  /^decision\s*(n°\s*\d+)?\s*:/, /\brejette\b|\bne retient pas\b|\brefuse\b/,
];
const PROPOSAL = /\b(propose|proposent|il est propose|suggere|suggerent|envisage|envisager|pourrait|pourraient|il faudrait|serait souhaitable|piste|pistes|a etudier|a l'etude|reflexion|hypothese|eventuel|eventuellement|souhaite|souhaitent|demande que|recommande|recommandation|idee)\b/;
const DISCUSSION = /\b(discussion|debat|echange|echanges|point d'information|information|rappelle|rappel|presente|presentation|expose|interroge|question)\b/;
const ACTION = /\b(est charge|sont charges|est chargee|est chargé|charge [A-Z]|se charge|se chargera|devra|devront|doit|doivent|sera charge|est mandate|mandate|a faire|action\s*:|responsable\s*:|prendre contact|contacter|preparer|transmettre|organiser|mettre en place|lancer|finaliser|rediger|envoyer)\b/;
const PROBLEM = /\b(probleme|problemes|difficulte|difficultes|retard|retards|deficit|insuffisan\w*|manque de|penurie|impaye\w*|dette\w*|litige\w*|sanction\w*|degradation|panne|defaillan\w*|plainte\w*|incident\w*|non paye\w*|tension\w* de tresorerie)\b/;
const RISK = /\b(risque\w*|menace\w*|pourrait entrainer|pourrait compromettre|danger|exposition|alerte)\b/;
const COMMITTEE = /\b(soumis (au|a l') ?(comite|assemblee|conseil)|validation du comite|approbation du comite|accord du comite|prochain comite|assemblee generale|vote du comite)\b/;
const FIN_WORDS = /\b(budget\w*|depense\w*|recette\w*|subvention\w*|sponsor\w*|contrat\w*|prime\w*|salaire\w*|tresorerie|financ\w*|cout\w*|devis|facture\w*|paiement\w*|cotisation\w*|billetterie|mad|dh|dirhams?)\b/;
const THEMES: [string, RegExp][] = [
  ['Finances', /\b(budget|depense|recette|subvention|tresorerie|financ|cout|devis|facture|paiement|dette|impaye|cotisation)/],
  ['Partenariats et sponsoring', /\b(sponsor|partenai|mecen|equipementier)/], ['Sportif', /\b(equipe premiere|entraineur|match|championnat|joueur|recrutement|staff technique|transfert|effectif)/],
  ['Formation des jeunes', /\b(formation|jeunes|academie|centre de formation|u1\d|u2\d|ecole de football)/], ['Infrastructures', /\b(stade|terrain|vestiaire|eclairage|pelouse|infrastructure|bus|travaux|siege)/],
  ['Gouvernance et administration', /\b(statuts|assemblee|election|bureau|licence|conformite|administratif|reglement|federation|ligue|frmf)/],
  ['Sécurité et supporters', /\b(securite|supporters|ultras|violence|stadier|billetterie)/], ['Communication', /\b(communication|reseaux sociaux|presse|media|site internet)/], ['Médical', /\b(medical|medecin|blessure|kine)/],
];
const STATUS_CUES: [string, RegExp][] = [['annulee', /\b(annule\w*|abandonne\w*|supprime\w*)\b/], ['reportee', /\b(reporte\w*|ajourne\w*|differe\w*|decale\w*)\b/], ['realisee', /\b(realise\w*|acheve\w*|effectue\w*|termine\w*|finalise\w*|livre\w*|regle\w*|paye\w*|solde\w*)\b/], ['en_cours', /\b(en cours|entame\w*|commence\w*|lance\w*)\b/]];
const STOP = new Set('alors aussi autre autres avant avec avoir cette celle celui chez comme dans depuis donc elle elles entre etre leur leurs mais meme moins nous notre plus pour quand quel quelle quelles sans selon sera seront sont sous tous tout toute toutes tres vous etait etaient ainsi apres afin cela ceci dont lors point points ordre jour reunion seance comite club president membres membre monsieur madame present presents question questions sujet egalement concernant suite cadre niveau partie cours'.split(' '));

export function amountIn(text: string): number | null {
  const m = text.match(/(\d{1,3}(?:[  .]\d{3})+|\d+)(?:,(\d{1,2}))?\s*(?:MAD|DH|Dhs?|dirhams?)\b/i);
  if (!m) return null;
  return Number(m[1].replace(/[  .]/g, '')) * 100 + (m[2] ? Number(m[2].padEnd(2, '0')) : 0);
}
/** Responsable explicitement nommé (« M. X est chargé de… », « Responsable : X », « (resp. X) »). Jamais déduit. */
export function responsibleIn(text: string): string | null {
  const pats = [
    /\b(?:responsable|resp\.|pilote|porteur)\s*:\s*([^.;,()]{2,60})/i,
    /\((?:resp\.?|responsable)\s*:?\s*([^)]{2,60})\)/i,
    /((?:M\.|Mme|Mlle|Monsieur|Madame|Dr|le|la)\s+[^.;,]{1,50}?|[A-ZÉ][\p{L}'-]+(?:\s+[A-ZÉ][\p{L}'-]+){0,3})\s+(?:est|sont|sera|seront)\s+(?:charg[ée]e?s?|mandat[ée]e?s?|responsables?)\s+(?:de|d'|du)/u,
    /\bcharge\s+((?:M\.|Mme|le|la)\s+[^.;,]{1,50}?|[A-ZÉ][\p{L}'-]+(?:\s+[A-ZÉ][\p{L}'-]+){0,3})\s+de\b/u,
    /^((?:(?:M\.|Mme|Mlle|Dr\.?)\s+)?[A-ZÉ][\p{L}'-]+(?:\s+[A-ZÉ][\p{L}'-]+){0,3}|(?:Le|La) [\p{L} ]{3,40}?)\s+(?:se charge|se chargera|devra|prendra contact|contactera|préparera|transmettra|organisera)\b/u,
  ];
  for (const re of pats) { const m = text.match(re); if (m) { const r = m[1].trim().replace(/^(le|la)\s+/i, (x) => x.charAt(0).toUpperCase() + x.slice(1)); if (r.length >= 2 && !/^(Il|Elle|Ils|Elles|On|Le comité|Le club)$/i.test(r)) return r; } }
  return null;
}
/** Échéance seulement si elle est écrite (« avant le 15/11/2026 », « d'ici le 30 novembre 2026 », « échéance : … »). */
export function deadlineIn(text: string): { date: string | null; raw: string } | null {
  const m = text.match(/\b(avant le|d'ici (?:le|au)|au plus tard le|pour le|jusqu'au|échéance\s*:|date limite\s*:|delai\s*:|délai\s*:)\s+([^.;,()]{3,40})/i);
  if (m) {
    const d = dateIn(m[2]);
    const explicitLabel = /[ée]ch[ée]ance|limite|d[ée]lai/i.test(m[1]);
    if (d) return { date: d.iso, raw: `${m[1]} ${d.raw}`.trim() };
    if (explicitLabel) return { date: null, raw: `${m[1]} ${m[2]}`.trim() };
  }
  const f = text.match(/\b(d'ici (?:la )?fin (?:de |d')?[\p{L}]+(?: \d{4})?|fin (?:janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)(?: \d{4})?|avant la fin de la saison|avant le prochain comité)\b/iu);
  return f ? { date: null, raw: f[1] } : null;
}

// ------------------------------------------------------------ Métadonnées
const TYPES: [string, RegExp][] = [
  ['assemblee_generale', /\bassemblee generale\b/], ['comite_directeur', /\bcomite directeur\b|\bconseil d'administration\b/], ['bureau', /\breunion du bureau\b|\bbureau (executif|directeur)\b/],
  ['commission_sportive', /\bcommission (sportive|technique)\b/], ['commission_financiere', /\bcommission (financiere|des finances)\b/], ['reunion_staff', /\breunion (du )?staff\b|\bstaff technique\b/], ['commission_jeunes', /\bcommission (des jeunes|formation)\b/],
];
export const MEETING_TYPES: Record<string, string> = { assemblee_generale: 'Assemblée générale', comite_directeur: 'Comité directeur', bureau: 'Bureau', commission_sportive: 'Commission sportive', commission_financiere: 'Commission financière', commission_jeunes: 'Commission des jeunes', reunion_staff: 'Réunion du staff', autre: 'Autre réunion' };

function metadata(units: Unit[]): Analysis['meta'] {
  const head = units.slice(0, 40);
  const mp = (value: any, u: Unit): MetaProv => ({ value, page: u.page, passage: u.text.slice(0, 300) });
  let title: MetaProv | null = null, type: MetaProv | null = null, date: MetaProv | null = null, participants: MetaProv | null = null, author: MetaProv | null = null, service: MetaProv | null = null;
  const t0 = head.find((u) => u.text.length >= 8 && u.text.length <= 140 && !/^(date|lieu|heure|présents?|absents?|excusés?|ordre du jour)\b/i.test(u.text));
  if (t0) title = mp(t0.text.replace(/[:.]$/, ''), t0);
  for (const u of head) { const n = norm(u.text); const ty = TYPES.find(([, re]) => re.test(n)); if (ty) { type = mp(ty[0], u); break; } }
  for (const u of head) {
    const n = norm(u.text);
    if (/\b(date|reunion du|seance du|tenue le|s'est tenue|reuni\w* le|le comite .* le)\b/.test(n) || /^date\s*:/.test(n)) { const d = dateIn(u.text); if (d) { date = mp(d.iso, u); break; } }
  }
  if (!date) { const u = head.slice(0, 8).find((x) => dateIn(x.text)); if (u) date = { ...mp(dateIn(u.text)!.iso, u), passage: `(date non étiquetée) ${u.text.slice(0, 280)}` }; }
  for (const u of head) {
    const m = u.text.match(/^(?:pr[ée]sents?|[ée]taient pr[ée]sents?|participants?|membres pr[ée]sents?)\s*:\s*(.+)$/i);
    if (m) { participants = mp(m[1].split(/\s*[,;]\s*|\s+et\s+/).map((x) => x.replace(/\.$/, '').trim()).filter((x) => x.length > 1), u); break; }
  }
  for (const u of units) {
    const m = u.text.match(/(?:secr[ée]taire de s[ée]ance|r[ée]dig[ée] par|r[ée]dacteur|rapporteur|compte rendu (?:[ée]tabli|r[ée]dig[ée]) par)\s*:?\s*((?:M\.|Mme|Mlle|Dr\.?|Pr\.?)?\s*[^.;,]{2,60})/i);
    if (m) { author = mp(m[1].trim(), u); break; }
  }
  for (const u of head) { const m = u.text.match(/^(?:service|d[ée]partement|direction)\s*:\s*(.{2,60})$/i); if (m) { service = mp(m[1].trim(), u); break; } }
  return { title, meeting_type: type, meeting_date: date, participants, author, service };
}

// ------------------------------------------------------------ Analyse
export function analyze(pages: PageText[]): Analysis {
  const units = toUnits(pages);
  const warnings: string[] = [];
  if (!units.length) warnings.push('Aucun texte exploitable : le document est vide ou illisible. Saisissez les informations manuellement si nécessaire.');
  const items: Extracted[] = [];
  let section: string | null = null;
  for (const u of units) {
    const n = norm(u.text);
    // titres de section (« Décisions », « Actions à mener », « Points divers »…)
    if (u.text.length < 60 && /^(\d+[.)]\s*)?(decisions?( prises)?|releve de decisions|actions?( a mener)?|plan d'action|suivi des actions|problemes?|difficultes|risques?|points? divers|ordre du jour|propositions?)\s*:?$/.test(n)) { section = n.replace(/^\d+[.)]\s*/, '').replace(/:$/, '').trim(); continue; }
    if (/^ordre du jour/.test(n)) continue;
    if (isHeading(u.text)) { section = n.replace(/^(\d+|[ivx]+)[.)-]\s*/, ''); continue; }
    if (/^(presents?|excuses?|absents?|lieu|date|heure|secretaire de seance|redige par)\s*:/.test(n)) continue;
    const cues: string[] = [];
    const isDecision = DECISION.some((re) => re.test(n)) || (section != null && /^(releve de )?decisions?/.test(section) && !PROPOSAL.test(n));
    const isProposal = PROPOSAL.test(n);
    const isAction = ACTION.test(n) || (section != null && /^(actions?|plan d'action)/.test(section));
    const isProblem = PROBLEM.test(n), isRisk = RISK.test(n);
    const resp = responsibleIn(u.text); const dl = deadlineIn(u.text); const amount = amountIn(u.text);
    const fin = amount != null || FIN_WORDS.test(n); const committee = COMMITTEE.test(n);
    const theme = THEMES.find(([, re]) => re.test(n))?.[0] ?? null;
    const base = { source_passage: u.text, page: u.page, position: u.position, responsible: resp, due_date: dl?.date ?? null, due_text: dl?.raw ?? null, amount_cents: amount, financial_impact: fin, needs_committee: committee, theme };
    const statusCue = STATUS_CUES.find(([, re]) => re.test(n))?.[0] ?? null;
    let kind: Extracted['kind'] | null = null; let conf = 0.6; let status: string | null = null;
    if (isDecision && !(isProposal && !DECISION.slice(0, 5).some((re) => re.test(n)))) {
      kind = 'decision'; conf = DECISION.slice(0, 4).some((re) => re.test(n)) ? 0.85 : 0.7; cues.push('formulation de décision');
      status = statusCue === 'annulee' || /\brejette\b|\bne retient pas\b|\brefuse\b/.test(n) ? 'annulee' : statusCue === 'reportee' ? 'reportee' : 'a_confirmer';
    } else if (isRisk && !isAction) { kind = 'risque'; conf = 0.65; cues.push('risque signalé'); }
    else if (isProposal && !isAction) { kind = 'proposition'; conf = 0.7; cues.push('proposition / piste (non décisionnelle)'); }
    else if (isAction && (resp || dl || /^(actions?|plan d'action)/.test(section ?? '') || /\b(est charge|se charge|sera charge|devra|devront|mandate)\b/.test(n))) { kind = 'action'; conf = resp ? 0.8 : 0.65; status = 'a_faire'; cues.push('action à mener'); }
    else if (isRisk) { kind = 'risque'; conf = 0.65; cues.push('risque signalé'); }
    else if (isProblem && !DISCUSSION.test(n.slice(0, 20))) { kind = 'probleme'; conf = 0.65; cues.push('problème signalé'); }
    if (!kind) continue;
    if (kind === 'proposition' && isDecision) cues.push('contient aussi une formulation de décision : à vérifier');
    items.push({ kind, text: u.text, ...base, confidence: conf, nature: 'fait', status, cues });
    // une décision qui confie explicitement une tâche donne aussi une action (liée), seulement si un responsable ou une échéance est écrit
    if (kind === 'decision' && (resp || dl) && isAction) items.push({ kind: 'action', text: u.text, ...base, confidence: 0.7, nature: 'fait', status: 'a_faire', cues: ['action découlant de la décision'] });
  }
  // Synthèse extractive (phrases du document, jamais reformulées), étiquetée comme automatique
  const pick = (k: string, nmax: number) => items.filter((i) => i.kind === k).slice(0, nmax).map((i) => ({ kind: k, text: i.text, page: i.page }));
  const counts = Object.fromEntries(['decision', 'action', 'probleme', 'risque', 'proposition'].map((k) => [k, items.filter((i) => i.kind === k).length]));
  const summary = { label: 'Synthèse automatique (extraits du document, à vérifier)', points: [...pick('decision', 5), ...pick('action', 3), ...pick('probleme', 2), ...pick('risque', 2)], counts };
  // Mots-clés : termes significatifs les plus fréquents
  const freq = new Map<string, number>();
  for (const u of units) for (const w of norm(u.text).replace(/[^a-z' -]/g, ' ').split(/[\s'-]+/)) if (w.length >= 5 && !STOP.has(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
  const keywords = [...freq.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([w]) => w);
  const themes = [...new Set(items.map((i) => i.theme).filter(Boolean) as string[])];
  return { meta: metadata(units), units, items, summary, keywords, themes, warnings };
}

// ------------------------------------------------------------ Suivi des décisions antérieures
const sig = (t: string) => new Set(norm(t).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w)).map((w) => w.replace(/(s|x)$/, '')));
export function overlap(a: string, b: string) {
  const A = sig(a), B = sig(b); if (!A.size || !B.size) return { score: 0, shared: 0 };
  let shared = 0; for (const w of A) if (B.has(w)) shared++;
  return { score: shared / Math.min(A.size, B.size), shared };
}
export interface Followup { item_id: number; kind: string; passage: string; page: number | null; score: number }
/** Repère dans un nouveau document les mentions des décisions / actions antérieures. Tout reste « à valider ». */
export function detectFollowups(prior: { id: number; text: string; status: string | null; kind: string }[], units: Unit[]): Followup[] {
  const out: Followup[] = [];
  for (const it of prior) {
    let best: { u: Unit; score: number } | null = null;
    for (const u of units) { const o = overlap(it.text, u.text); if (o.shared >= 3 && o.score >= 0.45 && (!best || o.score > best.score)) best = { u, score: o.score }; }
    if (!best) continue;
    const n = norm(best.u.text);
    const cue = STATUS_CUES.find(([, re]) => re.test(n))?.[0] ?? null;
    let kind = cue === 'realisee' ? 'realisee_declaree' : cue === 'reportee' ? 'reportee' : cue === 'annulee' ? 'annulee' : cue === 'en_cours' ? 'en_cours_declaree' : /\b(modifi\w*|remplac\w*|revu\w*|revis\w*|ajust\w*)\b/.test(n) ? 'modifiee' : 'mentionnee';
    // contradiction avec le statut déjà confirmé
    if ((it.status === 'realisee' && ['reportee', 'en_cours_declaree', 'annulee'].includes(kind)) || (it.status === 'annulee' && ['realisee_declaree', 'en_cours_declaree'].includes(kind))) kind = 'contradiction';
    out.push({ item_id: it.id, kind, passage: best.u.text, page: best.u.page, score: Math.round(best.score * 100) / 100 });
  }
  return out;
}

// ------------------------------------------------------------ Recherche en langage naturel (sur les éléments et passages autorisés)
export interface Query { kinds: string[]; late: boolean; notDone: boolean; noResponsible: boolean; noDeadline: boolean; financial: boolean; committee: boolean; year: number | null; terms: string[]; who: boolean; last: boolean }
const Q_STOP = new Set('quelles quels quelle quel sont etaient les des une un le la de du sur pour par dans avec qui que quoi est ont a au aux et ou comment combien liste lister donne donner montre montrer moi trouve trouver tous toutes tout prises prise prevues prevu concernant propos annees annee depuis entre derniere dernier dernieres reunion reunions compte comptes rendu rendus document documents archives dit decide decidees decisions decision actions action problemes probleme risques risque responsable responsables non realisees realisee retard sans echeance delai budget financier financiere financieres financiers impact comite valider validation'.split(' '));
export function parseQuestion(q: string): Query {
  const n = norm(q);
  const kinds: string[] = [];
  if (/\bdecision/.test(n)) kinds.push('decision'); if (/\baction|\btache|plan d'action/.test(n)) kinds.push('action');
  if (/\bprobleme|difficult|recurrent/.test(n)) kinds.push('probleme'); if (/\brisque/.test(n)) kinds.push('risque');
  if (/\bpropos|piste|suggest/.test(n)) kinds.push('proposition');
  const y = n.match(/\b(20\d{2})\b/);
  const terms = [...new Set(n.replace(/[^a-z0-9' -]/g, ' ').split(/[\s'-]+/).filter((w) => w.length >= 4 && !Q_STOP.has(w) && !STOP.has(w) && !/^20\d{2}$/.test(w)).map((w) => w.replace(/(s|x)$/, '')))];
  return { kinds, late: /\bretard|echu|depass/.test(n), notDone: /\bnon realise|pas (encore )?realise|non execute|en attente|pas ete (realise|execute)|restent/.test(n), noResponsible: /sans responsable|pas de responsable|aucun responsable/.test(n),
    noDeadline: /sans (echeance|delai|date)/.test(n), financial: /\bbudget|financ|depense|cout|montant|tresorerie|subvention|sponsor/.test(n), committee: /\bcomite|assemblee|bureau/.test(n) && /valid|approb|soumis/.test(n),
    year: y ? +y[1] : null, terms, who: /\bqui\b/.test(n), last: /\bderniere? reunion|dernier comite|derniere seance\b/.test(n) };
}
export function termScore(text: string, terms: string[]) {
  if (!terms.length) return 0;
  const s = sig(text); let hit = 0; for (const t of terms) if ([...s].some((w) => w === t || (t.length >= 5 && (w.startsWith(t.slice(0, 5)))))) hit++;
  return hit / terms.length;
}
