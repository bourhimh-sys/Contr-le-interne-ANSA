import { ReactNode, useMemo, useState } from 'react';
import { cx, inputCls } from './ui';
import { DeleteLink } from '../lib/deletion';

export interface Column<T> {
  key: string;
  label: string;
  render?: (row: T) => ReactNode;
  sortValue?: (row: T) => any;
  searchValue?: (row: T) => string;
  align?: 'right' | 'left' | 'center';
  className?: string;
  hideOnMobile?: boolean;
}

export function DataTable<T extends Record<string, any>>({ rows, columns: cols0, onRowClick, pageSize = 25, searchable = true, toolbar, empty = 'Aucune donnée.', rowKey = 'id', initialSort, footer, deletable }:
  { deletable?: { entity: string; onDone: () => void; when?: (r: T) => boolean; id?: (r: T) => number }; rows: T[]; columns: Column<T>[]; onRowClick?: (r: T) => void; pageSize?: number; searchable?: boolean; toolbar?: ReactNode; empty?: ReactNode; rowKey?: string; initialSort?: { key: string; dir: 1 | -1 }; footer?: ReactNode }) {
  const columns = useMemo<Column<T>[]>(() => (deletable ? [...cols0, { key: '__del', label: '', className: 'w-px whitespace-nowrap', render: (r: T) => (!deletable.when || deletable.when(r)) && <DeleteLink entity={deletable.entity} id={deletable.id ? deletable.id(r) : r.id} onDone={deletable.onDone} /> }] : cols0), [cols0, deletable]);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(initialSort ?? null);
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const n = search.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    let r = rows;
    if (n) r = rows.filter((row) => columns.some((c) => {
      const v = c.searchValue ? c.searchValue(row) : row[c.key];
      return v != null && String(v).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes(n);
    }));
    if (sort) {
      const col = columns.find((c) => c.key === sort.key);
      const get = (x: T) => (col?.sortValue ? col.sortValue(x) : x[sort.key]);
      r = [...r].sort((a, b) => { const va = get(a), vb = get(b); if (va == null) return 1; if (vb == null) return -1; return (va > vb ? 1 : va < vb ? -1 : 0) * sort.dir; });
    }
    return r;
  }, [rows, search, sort, columns]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const cur = Math.min(page, pages);
  const shown = filtered.slice((cur - 1) * pageSize, cur * pageSize);

  return (
    <div>
      {(searchable || toolbar) && (
        <div className="mb-3 flex flex-wrap items-end gap-2">
          {searchable && <input type="search" placeholder="Rechercher…" aria-label="Rechercher" className={cx(inputCls, 'max-w-xs')} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />}
          {toolbar}
        </div>
      )}
      <div className="overflow-x-auto rounded-md border border-stone-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wide text-ink-500">
            <tr>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={cx('whitespace-nowrap px-3 py-2', c.align === 'right' && 'text-right', c.hideOnMobile && 'hidden md:table-cell', c.className)}>
                  <button className="inline-flex items-center gap-1 uppercase hover:text-ink-900" onClick={() => setSort((s) => (s?.key === c.key ? { key: c.key, dir: (s.dir * -1) as 1 | -1 } : { key: c.key, dir: 1 }))}>
                    {c.label}{sort?.key === c.key && <span aria-hidden>{sort.dir === 1 ? '▲' : '▼'}</span>}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {shown.map((r, i) => (
              <tr key={r[rowKey] ?? i} onClick={onRowClick ? () => onRowClick(r) : undefined} className={cx(onRowClick && 'cursor-pointer hover:bg-brand-50/50')}>
                {columns.map((c) => <td key={c.key} className={cx('px-3 py-2 align-top', c.align === 'right' && 'whitespace-nowrap text-right tabular-nums', c.hideOnMobile && 'hidden md:table-cell', c.className)}>{c.render ? c.render(r) : r[c.key] ?? '—'}</td>)}
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={columns.length} className="px-3 py-8 text-center text-ink-500">{empty}</td></tr>}
          </tbody>
          {footer}
        </table>
      </div>
      <div className="mt-2 flex items-center justify-between text-xs text-ink-500">
        <span>{filtered.length} ligne(s){filtered.length !== rows.length ? ` sur ${rows.length}` : ''}</span>
        {pages > 1 && (
          <div className="flex items-center gap-1">
            <button className="rounded px-2 py-1 hover:bg-stone-100 disabled:opacity-40" disabled={cur <= 1} onClick={() => setPage(cur - 1)}>‹ Préc.</button>
            <span>Page {cur} / {pages}</span>
            <button className="rounded px-2 py-1 hover:bg-stone-100 disabled:opacity-40" disabled={cur >= pages} onClick={() => setPage(cur + 1)}>Suiv. ›</button>
          </div>
        )}
      </div>
    </div>
  );
}
