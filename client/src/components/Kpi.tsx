import { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, InfoTip, cx } from './ui';
import { dfr, dtfr, label, mad, num } from '../lib/format';

export function kpiDisplay(item: any, which: 'mensuel' | 'cumul' = 'cumul') {
  const r = item?.[which];
  if (!r) return '—';
  if (r.status !== 'ok') return label(r.status);
  const u = item.definition.unit;
  if (u === 'MAD') return mad(r.value, { compact: true });
  if (u === '%') return `${num(r.display)} %`;
  if (u === 'MAD/point' || u === 'MAD/joueur') return `${num(r.display, 0)} ${u}`;
  return num(r.display);
}

export function KpiInfo({ item, period, updated }: { item: any; period?: string; updated?: string | null }) {
  const d = item.definition;
  return (
    <InfoTip>
      <span className="block font-semibold text-ink-900">{d.code} · {d.name}</span>
      <span className="mt-1 block">{d.definition}</span>
      <span className="mt-1.5 block"><b>Formule :</b> {d.formula}</span>
      {period && <span className="mt-1 block"><b>Période :</b> {period}</span>}
      <span className="mt-1 block"><b>Source :</b> {d.source}</span>
      <span className="mt-1 block"><b>Sens :</b> {d.direction === 'hausse_favorable' ? 'une hausse est favorable' : d.direction === 'baisse_favorable' ? 'une baisse est favorable' : 'neutre'}</span>
      {d.interpretation && <span className="mt-1 block text-ink-500">{d.interpretation}</span>}
      {updated !== undefined && <span className="mt-1 block"><b>Dernière mise à jour des données :</b> {updated ? dtfr(updated) : 'aucune donnée'}</span>}
    </InfoTip>
  );
}

export function KpiCard({ title, value, item, sub, to, status, reason, reserves, period, updated, tone }:
  { title: string; value: ReactNode; item?: any; sub?: ReactNode; to?: string; status?: string; reason?: string; reserves?: string[]; period?: string; updated?: string | null; tone?: 'good' | 'bad' | null }) {
  const nav = useNavigate();
  return (
    <div role={to ? 'link' : undefined} tabIndex={to ? 0 : undefined} onClick={() => to && nav(to)} onKeyDown={(e) => e.key === 'Enter' && to && nav(to)}
      className={cx('group rounded-lg border border-stone-200 bg-white p-3.5 transition', to && 'cursor-pointer hover:border-brand-200 hover:shadow-sm')}>
      <div className="flex items-start justify-between gap-2">
        <div className="text-xs font-medium text-ink-500">{title}</div>
        {item ? <KpiInfo item={item} period={period} updated={updated} /> : null}
      </div>
      <div className={cx('mt-1.5 text-xl font-semibold tabular-nums tracking-tight', status && status !== 'ok' ? 'text-base text-amber-700' : tone === 'bad' ? 'text-red-700' : 'text-ink-900')}>{value}</div>
      {status && status !== 'ok' && reason && <div className="mt-1 text-[11px] leading-snug text-amber-800">{reason}</div>}
      {sub && <div className="mt-1 text-[11px] text-ink-500">{sub}</div>}
      {!!reserves?.length && <div className="mt-1.5"><Badge tone="warn">{reserves.length} réserve(s)</Badge><span className="sr-only">{reserves.join(' ')}</span></div>}
      {period && <div className="mt-1.5 text-[10px] uppercase tracking-wide text-ink-400">{period}</div>}
    </div>
  );
}

export function VarianceCell({ v, unit }: { v: any; unit: string }) {
  if (v.gap_value == null) return <span className="text-ink-400">—</span>;
  const u = unit === 'MAD' ? ' MAD' : unit === '%' ? ' pts' : '';
  return (
    <span className={cx('tabular-nums', v.assessment === 'defavorable' ? 'text-red-700' : v.assessment === 'favorable' ? 'text-emerald-700' : 'text-ink-700')}>
      {v.gap_value > 0 ? '+' : ''}{num(v.gap_value)}{u}{v.gap_relative != null && v.gap_relative_unit === '%' ? ` (${v.gap_relative > 0 ? '+' : ''}${num(v.gap_relative)} %)` : ''}
    </span>
  );
}

export const periodLabel = (p: { start: string; end: string }) => `du ${dfr(p.start)} au ${dfr(p.end)}`;
