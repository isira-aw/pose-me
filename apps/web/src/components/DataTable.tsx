import { ReactNode, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, qs } from '../lib/api';
import { Button, cx, Empty, Input, Spinner, useDebounced } from './ui';

export interface Column<T> {
  key: string;
  header: ReactNode;
  render?: (row: T) => ReactNode;
  className?: string;
  align?: 'right' | 'center';
}

export function Table<T>({ columns, rows, loading, onRowClick, empty = 'Nothing here yet', footer }: { columns: Column<T>[]; rows: T[]; loading?: boolean; onRowClick?: (r: T) => void; empty?: ReactNode; footer?: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={cx('px-3 py-2.5', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.className)}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={(r as { id?: string }).id ?? i} onClick={() => onRowClick?.(r)} className={cx('border-t border-slate-100', onRowClick && 'cursor-pointer hover:bg-slate-50')}>
              {columns.map((c) => (
                <td key={c.key} className={cx('px-3 py-2', c.align === 'right' && 'num text-right', c.align === 'center' && 'text-center', c.className)}>
                  {c.render ? c.render(r) : String((r as Record<string, unknown>)[c.key] ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {footer && <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-semibold">{footer}</tfoot>}
      </table>
      {loading && (
        <div className="flex justify-center py-6 text-slate-400">
          <Spinner />
        </div>
      )}
      {!loading && !rows.length && <Empty>{empty}</Empty>}
    </div>
  );
}

export interface Paged<T> {
  rows: T[];
  total?: number;
  page?: number;
  pageSize?: number;
  [k: string]: unknown;
}

/** A searchable, paged table fed by a list endpoint. */
export function PagedTable<T>({
  path,
  params = {},
  columns,
  onRowClick,
  searchPlaceholder = 'Search',
  toolbar,
  queryKey,
  summary,
}: {
  path: string;
  params?: Record<string, unknown>;
  columns: Column<T>[];
  onRowClick?: (r: T) => void;
  searchPlaceholder?: string | null;
  toolbar?: ReactNode;
  queryKey?: string;
  summary?: (d: Paged<T>) => ReactNode;
}) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const s = useDebounced(search);
  const pageSize = 50;
  const q = useQuery({
    queryKey: [queryKey ?? path, path, params, s, page],
    queryFn: () => api<Paged<T>>('GET', path + qs({ ...params, search: s, page, pageSize })),
    placeholderData: keepPreviousData,
  });
  const total = q.data?.total;
  const pages = total !== undefined ? Math.max(1, Math.ceil(total / pageSize)) : undefined;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {searchPlaceholder !== null && (
          <Input
            className="max-w-xs"
            placeholder={searchPlaceholder}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        )}
        {toolbar}
        {q.data && summary && <div className="ml-auto text-sm text-slate-600">{summary(q.data)}</div>}
      </div>
      <Table columns={columns} rows={q.data?.rows ?? []} loading={q.isLoading} onRowClick={onRowClick} />
      {(pages ?? 1) > 1 || (!pages && (q.data?.rows.length ?? 0) >= pageSize) ? (
        <div className="mt-3 flex items-center justify-end gap-2 text-sm">
          <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <span>
            Page {page}
            {pages ? ` of ${pages}` : ''}
          </span>
          <Button size="sm" variant="secondary" disabled={pages ? page >= pages : (q.data?.rows.length ?? 0) < pageSize} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
      ) : null}
    </div>
  );
}
