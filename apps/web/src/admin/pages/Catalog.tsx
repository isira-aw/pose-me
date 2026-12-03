import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Papa from 'papaparse';
import { api, errorMessage, qs } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { date, downloadCsv, money } from '../../lib/format';
import { printLabels } from '../../lib/printing';
import { Badge, Button, Card, Check, Field, Input, Modal, PageHeader, Select, Spinner, toast } from '../../components/ui';
import { PagedTable, Table } from '../../components/DataTable';
import { ProductPicker, ProductRow } from '../../components/ProductPicker';
import { useBranchScope, useBranches } from '../AdminApp';
import { useTill } from '../../pos/store';

interface Category {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
  showOnPos: boolean;
  color: string | null;
  isActive: boolean;
}
interface TaxRate {
  id: string;
  name: string;
  rate: string;
  isDefault: boolean;
}

export const useCategories = () => useQuery({ queryKey: ['categories'], queryFn: () => api<Category[]>('GET', '/catalog/categories') });
const useTaxes = () => useQuery({ queryKey: ['taxes'], queryFn: () => api<TaxRate[]>('GET', '/catalog/tax-rates') });

// ---------- Products ----------

export function ProductsPage() {
  const can = useCan();
  const branchId = useBranchScope();
  const cats = useCategories();
  const [edit, setEdit] = useState<string | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [lowStock, setLowStock] = useState(false);
  return (
    <div>
      <PageHeader
        title="Products"
        actions={
          can('products:manage') && (
            <>
              <Button variant="secondary" onClick={() => setImporting(true)}>
                Import from Excel / CSV
              </Button>
              <Button onClick={() => setEdit('new')}>Add product</Button>
            </>
          )
        }
      />
      <PagedTable<ProductRow>
        path="/catalog/products"
        params={{ branchId, categoryId, lowStock: lowStock || undefined }}
        searchPlaceholder="Name, SKU, barcode or PLU"
        onRowClick={(r) => can('products:manage') && setEdit(r.id)}
        toolbar={
          <>
            <Select className="w-48" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">All categories</option>
              {cats.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Check label="Low stock only" checked={lowStock} onChange={setLowStock} />
          </>
        }
        columns={[
          { key: 'sku', header: 'SKU' },
          { key: 'name', header: 'Name', render: (r) => <span className="font-medium">{r.name}{!r.isActive && <Badge tone="red"> inactive</Badge>}</span> },
          { key: 'barcodes', header: 'Barcode', render: (r) => r.barcodes[0] ?? '' },
          { key: 'categoryName', header: 'Category' },
          ...(can('products:view_cost') ? [{ key: 'costPrice', header: 'Cost', align: 'right' as const, render: (r: ProductRow) => money(r.costPrice) }] : []),
          { key: 'sellPrice', header: 'Price', align: 'right', render: (r) => `${money(r.sellPrice)}${r.isWeighed ? '/' + r.unit : ''}` },
          { key: 'stock', header: 'Stock', align: 'right', render: (r) => <span className={r.stock <= Number(r.reorderLevel) ? 'font-semibold text-red-600' : ''}>{r.stock}</span> },
        ]}
      />
      {edit && <ProductEditor id={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {importing && <ImportProducts onClose={() => setImporting(false)} />}
    </div>
  );
}

interface ProductForm {
  sku: string;
  name: string;
  nameLocal: string;
  categoryId: string;
  brand: string;
  unit: string;
  isWeighed: boolean;
  pluCode: string;
  costPrice: string;
  sellPrice: string;
  mrp: string;
  taxRateId: string;
  trackStock: boolean;
  reorderLevel: string;
  reorderQty: string;
  openPrice: boolean;
  allowDiscount: boolean;
  showOnPos: boolean;
  isActive: boolean;
  barcodes: { barcode: string; packQty: string; packPrice: string }[];
  generateBarcode: boolean;
  openingQty: string;
}

function ProductEditor({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const cats = useCategories();
  const taxes = useTaxes();
  const branchId = useBranchScope();
  const branches = useBranches();
  const [f, setF] = useState<ProductForm | null>(
    id
      ? null
      : {
          sku: '', name: '', nameLocal: '', categoryId: '', brand: '', unit: 'pcs', isWeighed: false, pluCode: '', costPrice: '', sellPrice: '', mrp: '', taxRateId: '',
          trackStock: true, reorderLevel: '0', reorderQty: '0', openPrice: false, allowDiscount: true, showOnPos: false, isActive: true, barcodes: [], generateBarcode: true, openingQty: '',
        },
  );
  const [openingBranch, setOpeningBranch] = useState(branchId ?? '');
  const [busy, setBusy] = useState(false);
  const detail = useQuery({
    queryKey: ['product', id],
    enabled: !!id,
    queryFn: async () => {
      const p = await api<Record<string, unknown> & { barcodes: { barcode: string; packQty: string; packPrice: string | null }[]; branchPrices: { branchId: string; sellPrice: string }[]; stockLevels: { branchId: string; qty: string }[] }>('GET', `/catalog/products/${id}`);
      const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
      setF({
        sku: s(p.sku), name: s(p.name), nameLocal: s(p.nameLocal), categoryId: s(p.categoryId), brand: s(p.brand), unit: s(p.unit), isWeighed: !!p.isWeighed, pluCode: s(p.pluCode),
        costPrice: s(p.costPrice), sellPrice: s(p.sellPrice), mrp: s(p.mrp), taxRateId: s(p.taxRateId), trackStock: !!p.trackStock, reorderLevel: s(p.reorderLevel), reorderQty: s(p.reorderQty),
        openPrice: !!p.openPrice, allowDiscount: !!p.allowDiscount, showOnPos: !!p.showOnPos, isActive: !!p.isActive,
        barcodes: p.barcodes.map((b) => ({ barcode: b.barcode, packQty: String(b.packQty), packPrice: s(b.packPrice) })), generateBarcode: false, openingQty: '',
      });
      return p;
    },
  });
  if (!f) return <Modal title="Product" onClose={onClose}><Spinner /></Modal>;
  const up = (patch: Partial<ProductForm>) => setF({ ...f, ...patch });
  const save = async () => {
    setBusy(true);
    try {
      const n = (v: string) => (v === '' ? null : Number(v));
      const body = {
        ...(f.sku ? { sku: f.sku } : {}),
        name: f.name, nameLocal: f.nameLocal || null, categoryId: f.categoryId || null, brand: f.brand || null, unit: f.unit, isWeighed: f.isWeighed, pluCode: f.pluCode || null,
        costPrice: Number(f.costPrice || 0), sellPrice: Number(f.sellPrice), mrp: n(f.mrp), taxRateId: f.taxRateId || null, trackStock: f.trackStock,
        reorderLevel: Number(f.reorderLevel || 0), reorderQty: Number(f.reorderQty || 0), openPrice: f.openPrice, allowDiscount: f.allowDiscount, showOnPos: f.showOnPos, isActive: f.isActive,
        barcodes: f.barcodes.filter((b) => b.barcode).map((b) => ({ barcode: b.barcode.trim(), packQty: Number(b.packQty || 1), packPrice: n(b.packPrice) })),
        generateBarcode: f.generateBarcode,
        ...(!id && f.openingQty && openingBranch ? { openingStock: { branchId: openingBranch, qty: Number(f.openingQty), unitCost: Number(f.costPrice || 0) } } : {}),
      };
      if (id) await api('PUT', `/catalog/products/${id}`, body);
      else await api('POST', '/catalog/products', body);
      toast.ok('Product saved');
      void qc.invalidateQueries({ queryKey: ['/catalog/products'] });
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const margin = Number(f.sellPrice) > 0 && Number(f.costPrice) > 0 ? ((Number(f.sellPrice) - Number(f.costPrice)) / Number(f.sellPrice)) * 100 : null;
  return (
    <Modal
      title={id ? `Edit ${f.name}` : 'New product'}
      onClose={onClose}
      size="xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={save} disabled={!f.name || f.sellPrice === ''}>Save product</Button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="Name" className="md:col-span-2"><Input value={f.name} onChange={(e) => up({ name: e.target.value })} autoFocus /></Field>
        <Field label="SKU" hint="Leave empty to number automatically"><Input value={f.sku} onChange={(e) => up({ sku: e.target.value })} /></Field>
        <Field label="Name in Sinhala / Tamil" hint="Shown on labels and HTML receipts"><Input value={f.nameLocal} onChange={(e) => up({ nameLocal: e.target.value })} /></Field>
        <Field label="Category">
          <Select value={f.categoryId} onChange={(e) => up({ categoryId: e.target.value })}>
            <option value="">None</option>
            {cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Brand"><Input value={f.brand} onChange={(e) => up({ brand: e.target.value })} /></Field>
        <Field label="Cost price"><Input type="number" value={f.costPrice} onChange={(e) => up({ costPrice: e.target.value })} /></Field>
        <Field label="Selling price" hint={margin !== null ? `Margin ${margin.toFixed(1)}%` : undefined}><Input type="number" value={f.sellPrice} onChange={(e) => up({ sellPrice: e.target.value })} /></Field>
        <Field label="MRP (printed price)"><Input type="number" value={f.mrp} onChange={(e) => up({ mrp: e.target.value })} /></Field>
        <Field label="Tax">
          <Select value={f.taxRateId} onChange={(e) => up({ taxRateId: e.target.value })}>
            <option value="">Default rate</option>
            {taxes.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Field label="Unit"><Input value={f.unit} onChange={(e) => up({ unit: e.target.value })} placeholder="pcs, kg, l" /></Field>
        <Field label="Scale PLU code" hint="Item code printed in weighing-scale barcodes"><Input value={f.pluCode} onChange={(e) => up({ pluCode: e.target.value })} /></Field>
        <Field label="Reorder level"><Input type="number" value={f.reorderLevel} onChange={(e) => up({ reorderLevel: e.target.value })} /></Field>
        <Field label="Reorder quantity"><Input type="number" value={f.reorderQty} onChange={(e) => up({ reorderQty: e.target.value })} /></Field>
        <div className="md:col-span-3 grid gap-x-6 md:grid-cols-3">
          <Check label="Sold by weight" checked={f.isWeighed} onChange={(v) => up({ isWeighed: v, unit: v ? 'kg' : f.unit })} />
          <Check label="Track stock" checked={f.trackStock} onChange={(v) => up({ trackStock: v })} />
          <Check label="Price typed at till" checked={f.openPrice} onChange={(v) => up({ openPrice: v })} />
          <Check label="Discounts allowed" checked={f.allowDiscount} onChange={(v) => up({ allowDiscount: v })} />
          <Check label="Quick button on till" checked={f.showOnPos} onChange={(v) => up({ showOnPos: v })} />
          <Check label="Active" checked={f.isActive} onChange={(v) => up({ isActive: v })} />
        </div>
      </div>
      <div className="mt-5">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="font-semibold">Barcodes</h3>
          <Button size="sm" variant="secondary" onClick={() => up({ barcodes: [...f.barcodes, { barcode: '', packQty: '1', packPrice: '' }] })}>Add barcode</Button>
        </div>
        {f.barcodes.map((b, i) => (
          <div key={i} className="mb-2 grid grid-cols-[1fr_120px_140px_auto] gap-2">
            <Input placeholder="Barcode" value={b.barcode} onChange={(e) => up({ barcodes: f.barcodes.map((x, j) => (j === i ? { ...x, barcode: e.target.value } : x)) })} />
            <Input placeholder="Units per scan" value={b.packQty} onChange={(e) => up({ barcodes: f.barcodes.map((x, j) => (j === i ? { ...x, packQty: e.target.value } : x)) })} />
            <Input placeholder="Pack price (optional)" value={b.packPrice} onChange={(e) => up({ barcodes: f.barcodes.map((x, j) => (j === i ? { ...x, packPrice: e.target.value } : x)) })} />
            <Button variant="ghost" onClick={() => up({ barcodes: f.barcodes.filter((_, j) => j !== i) })}>Remove</Button>
          </div>
        ))}
        {!f.barcodes.length && !f.isWeighed && <Check label="No maker barcode: create an in-store barcode" checked={f.generateBarcode} onChange={(v) => up({ generateBarcode: v })} />}
      </div>
      {!id && (
        <div className="mt-4 grid grid-cols-2 gap-3 md:w-2/3">
          <Field label="Opening stock quantity"><Input type="number" value={f.openingQty} onChange={(e) => up({ openingQty: e.target.value })} /></Field>
          <Field label="At branch">
            <Select value={openingBranch} onChange={(e) => setOpeningBranch(e.target.value)} disabled={!!useSession.getState().user?.branchId}>
              <option value="">Choose</option>
              {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        </div>
      )}
      {id && detail.data && (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <BranchPrices productId={id} prices={detail.data.branchPrices} />
          <div>
            <h3 className="mb-2 font-semibold">Stock by branch</h3>
            {detail.data.stockLevels.map((s) => (
              <div key={s.branchId} className="flex justify-between border-b py-1 text-sm">
                <span>{branches.data?.find((b) => b.id === s.branchId)?.name}</span>
                <span className="num">{Number(s.qty)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

function BranchPrices({ productId, prices }: { productId: string; prices: { branchId: string; sellPrice: string }[] }) {
  const branches = useBranches();
  const qc = useQueryClient();
  const set = async (branchId: string, value: string) => {
    try {
      await api('PUT', `/catalog/products/${productId}/branch-price`, { branchId, sellPrice: value === '' ? null : Number(value) });
      toast.ok('Branch price saved');
      void qc.invalidateQueries({ queryKey: ['product', productId] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <div>
      <h3 className="mb-2 font-semibold">Branch prices</h3>
      <p className="mb-2 text-xs text-slate-500">Leave empty to use the main selling price.</p>
      {branches.data?.map((b) => (
        <div key={b.id} className="mb-1 flex items-center gap-2 text-sm">
          <span className="w-32">{b.name}</span>
          <Input className="w-32" defaultValue={prices.find((p) => p.branchId === b.id)?.sellPrice ?? ''} onBlur={(e) => e.target.value !== (prices.find((p) => p.branchId === b.id)?.sellPrice ?? '') && set(b.id, e.target.value)} />
        </div>
      ))}
    </div>
  );
}

const IMPORT_COLUMNS = ['sku', 'barcode', 'name', 'category', 'brand', 'unit', 'isWeighed', 'pluCode', 'costPrice', 'sellPrice', 'mrp', 'taxRate', 'reorderLevel', 'openingQty'];

function ImportProducts({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const branchId = useBranchScope();
  const branches = useBranches();
  const [branch, setBranch] = useState(branchId ?? '');
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ created: number; updated: number; errors: { row: number; message: string }[] } | null>(null);
  const load = (file: File) =>
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim(),
      complete: (r) => setRows(r.data),
    });
  const run = async () => {
    setBusy(true);
    try {
      const clean = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => [k, k === 'isWeighed' ? ['1', 'true', 'yes', 'y'].includes(String(v).toLowerCase()) : v])));
      setResult(await api('POST', '/catalog/products/import', { rows: clean, branchId: branch || undefined }));
      void qc.invalidateQueries({ queryKey: ['/catalog/products'] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Import products" onClose={onClose} size="lg">
      <p className="mb-2 text-sm text-slate-600">
        Save your Excel sheet as CSV with these column headings (only name and sellPrice are required). Existing products are matched by SKU, then barcode, and updated.
      </p>
      <div className="mb-3 rounded bg-slate-50 p-2 font-mono text-xs">{IMPORT_COLUMNS.join(', ')}</div>
      <Button size="sm" variant="secondary" onClick={() => downloadCsv('product-template.csv', [Object.fromEntries(IMPORT_COLUMNS.map((c) => [c, c === 'name' ? 'Sample item' : c === 'sellPrice' ? '100' : '']))])}>
        Download template
      </Button>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <Field label="CSV file"><input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0] && load(e.target.files[0])} /></Field>
        <Field label="Put opening quantities into branch">
          <Select value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">Do not add stock</option>
            {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
      </div>
      {rows.length > 0 && !result && (
        <div className="mt-3">
          <p className="mb-2 text-sm">{rows.length} rows ready. First rows:</p>
          <Table columns={['name', 'sku', 'barcode', 'sellPrice', 'category'].map((k) => ({ key: k, header: k }))} rows={rows.slice(0, 5)} />
          <Button className="mt-3" loading={busy} onClick={run}>Import {rows.length} products</Button>
        </div>
      )}
      {result && (
        <div className="mt-3 text-sm">
          <p className="font-semibold">{result.created} created, {result.updated} updated, {result.errors.length} errors</p>
          {result.errors.slice(0, 50).map((e) => <p key={e.row} className="text-red-600">Row {e.row}: {e.message}</p>)}
        </div>
      )}
    </Modal>
  );
}

// ---------- Categories ----------

export function CategoriesPage() {
  const can = useCan();
  const cats = useCategories();
  const qc = useQueryClient();
  const [edit, setEdit] = useState<Partial<Category> | null>(null);
  const save = async () => {
    try {
      const body = { name: edit!.name, parentId: edit!.parentId || null, sortOrder: Number(edit!.sortOrder ?? 0), showOnPos: !!edit!.showOnPos, color: edit!.color || null, isActive: edit!.isActive !== false };
      if (edit!.id) await api('PUT', `/catalog/categories/${edit!.id}`, body);
      else await api('POST', '/catalog/categories', body);
      void qc.invalidateQueries({ queryKey: ['categories'] });
      setEdit(null);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <div>
      <PageHeader title="Categories" actions={can('products:manage') && <Button onClick={() => setEdit({ isActive: true })}>Add category</Button>} />
      <Table
        rows={cats.data ?? []}
        loading={cats.isLoading}
        onRowClick={(r) => can('products:manage') && setEdit(r)}
        columns={[
          { key: 'name', header: 'Name' },
          { key: 'parentId', header: 'Parent', render: (r) => cats.data?.find((c) => c.id === r.parentId)?.name ?? '' },
          { key: 'showOnPos', header: 'Till tab', render: (r) => (r.showOnPos ? 'Yes' : '') },
          { key: 'isActive', header: 'Status', render: (r) => (r.isActive ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>) },
        ]}
      />
      {edit && (
        <Modal title={edit.id ? 'Edit category' : 'New category'} onClose={() => setEdit(null)} footer={<Button onClick={save} disabled={!edit.name}>Save</Button>}>
          <div className="space-y-3">
            <Field label="Name"><Input value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus /></Field>
            <Field label="Parent category">
              <Select value={edit.parentId ?? ''} onChange={(e) => setEdit({ ...edit, parentId: e.target.value })}>
                <option value="">None</option>
                {cats.data?.filter((c) => c.id !== edit.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Sort order"><Input type="number" value={edit.sortOrder ?? 0} onChange={(e) => setEdit({ ...edit, sortOrder: Number(e.target.value) })} /></Field>
            <Check label="Show as a tab on the till" checked={!!edit.showOnPos} onChange={(v) => setEdit({ ...edit, showOnPos: v })} />
            <Check label="Active" checked={edit.isActive !== false} onChange={(v) => setEdit({ ...edit, isActive: v })} />
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---------- Promotions ----------

interface Promo {
  id?: string;
  name: string;
  type: 'PERCENT' | 'AMOUNT' | 'FIXED_PRICE' | 'BUY_X_GET_Y' | 'MULTI_BUY';
  value: string | number;
  buyQty?: number | null;
  getQty?: number | null;
  minQty?: string | number | null;
  appliesToAll: boolean;
  productIds: string[];
  categoryIds: string[];
  branchIds: string[];
  startAt?: string | null;
  endAt?: string | null;
  isActive: boolean;
}

const PROMO_TYPES: Record<Promo['type'], string> = {
  PERCENT: 'Percent off',
  AMOUNT: 'Amount off each',
  FIXED_PRICE: 'Special price each',
  BUY_X_GET_Y: 'Buy X get Y free',
  MULTI_BUY: 'X for a price (e.g. 3 for 500)',
};

export function PromotionsPage() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['promotions'], queryFn: () => api<Promo[]>('GET', '/catalog/promotions') });
  const [edit, setEdit] = useState<Promo | null>(null);
  const describe = (p: Promo) =>
    p.type === 'PERCENT' ? `${p.value}% off` : p.type === 'AMOUNT' ? `Rs ${p.value} off` : p.type === 'FIXED_PRICE' ? `Now Rs ${p.value}` : p.type === 'BUY_X_GET_Y' ? `Buy ${p.buyQty} get ${p.getQty}` : `${p.buyQty} for Rs ${p.value}`;
  return (
    <div>
      <PageHeader
        title="Promotions"
        subtitle="The till applies the best promotion for each item automatically."
        actions={can('promotions:manage') && <Button onClick={() => setEdit({ name: '', type: 'PERCENT', value: '', appliesToAll: false, productIds: [], categoryIds: [], branchIds: [], isActive: true })}>New promotion</Button>}
      />
      <Table
        rows={q.data ?? []}
        loading={q.isLoading}
        onRowClick={(r) => can('promotions:manage') && setEdit(r)}
        columns={[
          { key: 'name', header: 'Name' },
          { key: 'type', header: 'Offer', render: describe },
          { key: 'scope', header: 'Applies to', render: (r) => (r.appliesToAll ? 'All items' : `${r.productIds.length} items, ${r.categoryIds.length} categories`) },
          { key: 'dates', header: 'Dates', render: (r) => `${r.startAt ? date(r.startAt) : 'Now'} to ${r.endAt ? date(r.endAt) : 'no end'}` },
          { key: 'isActive', header: 'Status', render: (r) => (r.isActive && (!r.endAt || new Date(r.endAt) > new Date()) ? <Badge tone="green">Running</Badge> : <Badge>Off</Badge>) },
        ]}
      />
      {edit && <PromoEditor promo={edit} onClose={() => { setEdit(null); void qc.invalidateQueries({ queryKey: ['promotions'] }); }} />}
    </div>
  );
}

function PromoEditor({ promo, onClose }: { promo: Promo; onClose: () => void }) {
  const [p, setP] = useState<Promo>(promo);
  const [names, setNames] = useState<Record<string, string>>({});
  const cats = useCategories();
  const branches = useBranches();
  const products = useQuery({
    queryKey: ['promo-products', promo.productIds],
    enabled: promo.productIds.length > 0,
    queryFn: async () => Promise.all(promo.productIds.slice(0, 100).map((id) => api<{ id: string; name: string }>('GET', `/catalog/products/${id}`))),
  });
  const nameOf = (id: string) => names[id] ?? products.data?.find((x) => x.id === id)?.name ?? id.slice(0, 8);
  const save = async () => {
    try {
      const body = { ...p, value: Number(p.value), buyQty: p.buyQty || null, getQty: p.getQty || null, minQty: p.minQty ? Number(p.minQty) : null, startAt: p.startAt || null, endAt: p.endAt || null };
      delete (body as Partial<Promo>).id;
      for (const k of ['createdAt', 'updatedAt', 'rowVersion', 'versionAt', 'syncOrigin']) delete (body as Record<string, unknown>)[k];
      if (p.id) await api('PUT', `/catalog/promotions/${p.id}`, body);
      else await api('POST', '/catalog/promotions', body);
      toast.ok('Promotion saved');
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const dt = (v?: string | null) => (v ? v.slice(0, 10) : '');
  return (
    <Modal title={p.id ? 'Edit promotion' : 'New promotion'} onClose={onClose} size="lg" footer={<Button onClick={save} disabled={!p.name}>Save</Button>}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Name (shown on the receipt)"><Input value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} /></Field>
        <Field label="Type">
          <Select value={p.type} onChange={(e) => setP({ ...p, type: e.target.value as Promo['type'] })}>
            {Object.entries(PROMO_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        {p.type !== 'BUY_X_GET_Y' && <Field label={p.type === 'PERCENT' ? 'Percent' : p.type === 'MULTI_BUY' ? 'Price for the group' : 'Amount'}><Input type="number" value={p.value} onChange={(e) => setP({ ...p, value: e.target.value })} /></Field>}
        {(p.type === 'BUY_X_GET_Y' || p.type === 'MULTI_BUY') && <Field label={p.type === 'MULTI_BUY' ? 'Quantity in the group' : 'Buy quantity'}><Input type="number" value={p.buyQty ?? ''} onChange={(e) => setP({ ...p, buyQty: Number(e.target.value) })} /></Field>}
        {p.type === 'BUY_X_GET_Y' && <Field label="Free quantity"><Input type="number" value={p.getQty ?? ''} onChange={(e) => setP({ ...p, getQty: Number(e.target.value) })} /></Field>}
        <Field label="Minimum quantity (optional)"><Input type="number" value={p.minQty ?? ''} onChange={(e) => setP({ ...p, minQty: e.target.value })} /></Field>
        <Field label="Starts"><Input type="date" value={dt(p.startAt)} onChange={(e) => setP({ ...p, startAt: e.target.value || null })} /></Field>
        <Field label="Ends (last day included)"><Input type="date" value={dt(p.endAt)} onChange={(e) => setP({ ...p, endAt: e.target.value ? `${e.target.value}T23:59:59` : null })} /></Field>
      </div>
      <Check label="Applies to all items" checked={p.appliesToAll} onChange={(v) => setP({ ...p, appliesToAll: v })} />
      {!p.appliesToAll && (
        <div className="mt-2 grid gap-4 md:grid-cols-2">
          <div>
            <h4 className="mb-1 text-sm font-semibold">Items</h4>
            <ProductPicker onPick={(x) => { setNames({ ...names, [x.id]: x.name }); setP({ ...p, productIds: [...new Set([...p.productIds, x.id])] }); }} />
            {p.productIds.map((id) => (
              <div key={id} className="flex justify-between border-b py-1 text-sm">
                {nameOf(id)}
                <button className="text-red-600" onClick={() => setP({ ...p, productIds: p.productIds.filter((x) => x !== id) })}>×</button>
              </div>
            ))}
          </div>
          <div>
            <h4 className="mb-1 text-sm font-semibold">Categories</h4>
            {cats.data?.map((c) => <Check key={c.id} label={c.name} checked={p.categoryIds.includes(c.id)} onChange={() => setP({ ...p, categoryIds: toggle(p.categoryIds, c.id) })} />)}
          </div>
        </div>
      )}
      <div className="mt-3">
        <h4 className="mb-1 text-sm font-semibold">Branches (none ticked = all branches)</h4>
        <div className="flex flex-wrap gap-4">
          {branches.data?.map((b) => <Check key={b.id} label={b.name} checked={p.branchIds.includes(b.id)} onChange={() => setP({ ...p, branchIds: toggle(p.branchIds, b.id) })} />)}
        </div>
      </div>
      <Check label="Active" checked={p.isActive} onChange={(v) => setP({ ...p, isActive: v })} />
    </Modal>
  );
}

// ---------- Labels ----------

export function LabelsPage() {
  const hardware = useTill((s) => s.hardware);
  const terminalToken = useSession((s) => s.terminalToken);
  const [items, setItems] = useState<{ productId: string; name: string; price: string; copies: number }[]>([]);
  const [template, setTemplate] = useState<'product' | 'shelf'>('product');
  const [sheet, setSheet] = useState(false);
  const [grn, setGrn] = useState('');
  const [busy, setBusy] = useState(false);
  const fromGrn = async () => {
    try {
      const r = await api<{ rows: { id: string; number: string }[] }>('GET', '/purchasing/receipts' + qs({ search: grn, pageSize: 1 }));
      if (!r.rows[0]) return toast.error('GRN not found');
      const list = await api<{ productId: string; copies: number }[]>('GET', `/labels/from-grn/${r.rows[0].id}`);
      const names = await Promise.all(list.map((l) => api<{ name: string; sellPrice: string }>('GET', `/catalog/products/${l.productId}`)));
      setItems(list.map((l, i) => ({ ...l, name: names[i].name, price: names[i].sellPrice })));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const print = async () => {
    setBusy(true);
    try {
      await printLabels(items.map((i) => ({ productId: i.productId, copies: i.copies })), template, terminalToken ? hardware : null, sheet);
      toast.ok('Labels sent to printer');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <PageHeader title="Labels & barcodes" subtitle="Price labels for products and shelves. Uses this till's label printer if set, otherwise your normal printer." />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Add items" className="lg:col-span-2">
          <ProductPicker onPick={(p) => setItems([...items, { productId: p.id, name: p.name, price: p.sellPrice, copies: 1 }])} />
          <div className="mt-2 flex gap-2">
            <Input className="max-w-xs" placeholder="Or load a GRN number" value={grn} onChange={(e) => setGrn(e.target.value)} />
            <Button variant="secondary" onClick={fromGrn}>Load GRN items</Button>
          </div>
          <div className="mt-3">
            {items.map((it, i) => (
              <div key={i} className="flex items-center gap-2 border-b py-1 text-sm">
                <span className="flex-1">{it.name}</span>
                <span className="num w-24 text-right">{money(it.price)}</span>
                <Input className="w-20" type="number" value={it.copies} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, copies: Math.max(1, Number(e.target.value)) } : x)))} />
                <button className="text-red-600" onClick={() => setItems(items.filter((_, j) => j !== i))}>×</button>
              </div>
            ))}
          </div>
        </Card>
        <Card title="Print">
          <Field label="Label type">
            <Select value={template} onChange={(e) => setTemplate(e.target.value as 'product' | 'shelf')}>
              <option value="product">Product sticker</option>
              <option value="shelf">Shelf label</option>
            </Select>
          </Field>
          <Check label="A4 sticker sheet (office printer)" checked={sheet} onChange={setSheet} />
          <p className="my-2 text-sm text-slate-600">{items.reduce((a, i) => a + i.copies, 0)} labels</p>
          <Button className="w-full" loading={busy} disabled={!items.length} onClick={print}>Print labels</Button>
        </Card>
      </div>
    </div>
  );
}
