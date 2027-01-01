const nf2 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const nfx = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });

/** Centimes -> « 12 345,00 MAD » */
export const mad = (cents: number | null | undefined, opts: { compact?: boolean } = {}) => {
  if (cents == null) return '—';
  const v = cents / 100;
  if (opts.compact && Math.abs(v) >= 1_000_000) return `${nfx.format(Math.round(v / 10_000) / 100)} M MAD`;
  if (opts.compact && Math.abs(v) >= 10_000) return `${nf0.format(v)} MAD`;
  return `${nf2.format(v)} MAD`;
};
export const madUnits = (v: number | null | undefined) => (v == null ? '—' : `${nf0.format(v)} MAD`);
export const num = (v: number | null | undefined, d = 2) => (v == null ? '—' : new Intl.NumberFormat('fr-FR', { maximumFractionDigits: d }).format(v));
export const pct = (v: number | null | undefined) => (v == null ? '—' : `${nfx.format(v)} %`);

/** 'AAAA-MM-JJ' -> 'JJ/MM/AAAA' */
export const dfr = (d?: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—');
export const dtfr = (d?: string | null) => (d ? new Date(d).toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca', dateStyle: 'short', timeStyle: 'short' }) : '—');
export const monthLabel = (m: string) => new Date(m.slice(0, 7) + '-15T12:00:00Z').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const monthShort = (m: string) => new Date(m.slice(0, 7) + '-15T12:00:00Z').toLocaleDateString('fr-FR', { month: 'short', timeZone: 'UTC' }).replace('.', '');

export const todayISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(new Date());

/** Saisie « 12 345,50 » -> centimes ; null si vide ; NaN si invalide */
export function parseMad(s: string): number | null {
  const t = String(s ?? '').replace(/\s| | /g, '').replace(',', '.');
  if (!t) return null;
  if (!/^-?\d+(\.\d{0,2})?$/.test(t)) return NaN;
  return Math.round(Number(t) * 100);
}
export const centsToInput = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));

export const STATUS_LABELS: Record<string, string> = {
  prevue: 'Prévue', due: 'Due', partiellement_encaissee: 'Partiellement encaissée', encaissee: 'Encaissée', en_retard: 'En retard', annulee: 'Annulée',
  engagee: 'Engagée', acompte_verse: 'Acompte versé', a_payer: 'À payer', partiellement_payee: 'Partiellement payée', payee: 'Payée', echue_impayee: 'Échue impayée',
  brouillon: 'Brouillon', soumis: 'Soumis', approuve: 'Approuvé', remplace: 'Remplacé', rejete: 'Rejeté', propose: 'Proposé',
  ouverte: 'Ouverte', en_cours: 'En cours', resolue: 'Résolue', ignoree: 'Classée sans suite',
  planifiee: 'Planifiée', realisee: 'Réalisée', abandonnee: 'Abandonnée',
  saisie_complete: 'Saisie complète', cloturee: 'Clôturée', valide: 'Validé', a_valider: 'À valider', conteste: 'Contesté',
  previsualise: 'Prévisualisé', annule: 'Annulé', ok: 'Valide', erreur: 'Erreur', doublon: 'Doublon',
  actif: 'Actif', termine: 'Terminé', resilie: 'Résilié', en_negociation: 'En négociation',
  haute: 'Haute', moyenne: 'Moyenne', basse: 'Basse', non_calculable: 'Non calculable', donnees_manquantes: 'Données manquantes',
  favorable: 'Favorable', defavorable: 'Défavorable', conforme: 'Conforme', indetermine: '—',
};
export const label = (k?: string | null) => (k ? STATUS_LABELS[k] ?? k : '—');

export type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'info';
export const TONES: Record<string, Tone> = {
  encaissee: 'good', payee: 'good', approuve: 'good', resolue: 'good', realisee: 'good', valide: 'good', cloturee: 'neutral', saisie_complete: 'good', ok: 'good', favorable: 'good', conforme: 'good', actif: 'good',
  en_retard: 'bad', echue_impayee: 'bad', rejete: 'bad', haute: 'bad', erreur: 'bad', defavorable: 'bad', conteste: 'bad', donnees_manquantes: 'warn',
  partiellement_encaissee: 'warn', partiellement_payee: 'warn', acompte_verse: 'warn', soumis: 'info', en_cours: 'info', ouverte: 'warn', moyenne: 'warn', doublon: 'warn', non_calculable: 'warn', a_valider: 'info', propose: 'info',
  due: 'info', a_payer: 'info', prevue: 'neutral', engagee: 'neutral', brouillon: 'neutral', annulee: 'neutral', annule: 'neutral', remplace: 'neutral', basse: 'neutral', planifiee: 'neutral', abandonnee: 'neutral', ignoree: 'neutral',
};
