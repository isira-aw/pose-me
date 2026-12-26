import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_SETTINGS, mergeSettings, ShopSettings, SyncStatus, TerminalHardware, TerminalPrinterConfig } from '@pos/shared';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { dateTime } from '../../lib/format';
import { bridge } from '../../lib/printing';
import { Badge, Button, Card, Check, Field, Input, Modal, PageHeader, Select, Spinner, Tabs, Textarea, toast } from '../../components/ui';
import { PagedTable, Table } from '../../components/DataTable';
import { Branch, useBranches, useBranchScope } from '../AdminApp';
import { DateRange, endOfDay } from './Sales';
import { toInputDate, daysAgo } from '../../lib/format';

// ---------- Branches ----------

export function BranchesPage() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['branches-all'], queryFn: () => api<Branch[]>('GET', '/branches?all=true') });
  const [edit, setEdit] = useState<Partial<Branch> | null>(null);
  const save = async () => {
    try {
      const body = { code: edit!.code, name: edit!.name, address: edit!.address || null, phone: edit!.phone || null, isActive: edit!.isActive !== false, syncEnabled: edit!.syncEnabled !== false };
      if (edit!.id) await api('PUT', `/branches/${edit!.id}`, body);
      else await api('POST', '/branches', body);
      void qc.invalidateQueries();
      setEdit(null);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <div>
      <PageHeader title="Branches" actions={can('branches:manage') && <Button onClick={() => setEdit({ isActive: true, syncEnabled: true })}>Add branch</Button>} />
      <Table
        rows={q.data ?? []}
        loading={q.isLoading}
        onRowClick={(r) => (can('branches:manage') || can('branches:edit_own')) && setEdit(r)}
        columns={[
          { key: 'code', header: 'Code' },
          { key: 'name', header: 'Name' },
          { key: 'address', header: 'Address' },
          { key: 'phone', header: 'Phone' },
          { key: 'syncEnabled', header: 'Sync', render: (r) => (r.syncEnabled ? 'On' : 'Off') },
          { key: 'isActive', header: '', render: (r) => (r.isActive ? <Badge tone="green">Active</Badge> : <Badge>Closed</Badge>) },
        ]}
      />
      {edit && (
        <Modal title={edit.id ? `Edit ${edit.name}` : 'New branch'} onClose={() => setEdit(null)} footer={<Button onClick={save} disabled={!edit.code || !edit.name}>Save</Button>}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Code" hint="2-6 letters, used in bill numbers"><Input value={edit.code ?? ''} disabled={!!edit.id && !can('branches:manage')} onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })} /></Field>
            <Field label="Name"><Input value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Address (printed on receipts)" className="col-span-2"><Input value={edit.address ?? ''} onChange={(e) => setEdit({ ...edit, address: e.target.value })} /></Field>
            <Field label="Phone"><Input value={edit.phone ?? ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field>
          </div>
          {can('branches:manage') && (
            <>
              <Check label="Branch server syncs with head office" hint="Untick to run this branch on its own" checked={edit.syncEnabled !== false} onChange={(v) => setEdit({ ...edit, syncEnabled: v })} />
              <Check label="Active" checked={edit.isActive !== false} onChange={(v) => setEdit({ ...edit, isActive: v })} />
            </>
          )}
        </Modal>
      )}
    </div>
  );
}

// ---------- Tills and devices ----------

interface TerminalRow {
  id: string;
  branchId: string;
  code: string;
  name: string;
  isActive: boolean;
  lastSeenAt: string | null;
  appVersion: string | null;
  branchCode: string;
  branchName: string;
  hardware: TerminalHardware;
}

export function TerminalsPage() {
  const can = useCan();
  const branchId = useBranchScope();
  const q = useQuery({ queryKey: ['terminals', branchId], queryFn: () => api<TerminalRow[]>('GET', '/terminals' + (branchId ? `?branchId=${branchId}` : '')) });
  const [edit, setEdit] = useState<Partial<TerminalRow> | null>(null);
  const online = (t: TerminalRow) => t.lastSeenAt && Date.now() - new Date(t.lastSeenAt).getTime() < 5 * 60_000;
  return (
    <div>
      <PageHeader
        title="Tills & devices"
        subtitle="Each checkout counter is a till. Set its printers, cash drawer and scale here, then pair the computer from its till screen."
        actions={can('system:devices') && <Button onClick={() => setEdit({ isActive: true, branchId: branchId ?? '' })}>Add till</Button>}
      />
      <Table
        rows={q.data ?? []}
        loading={q.isLoading}
        onRowClick={(r) => can('system:devices') && setEdit(r)}
        columns={[
          { key: 'branchName', header: 'Branch' },
          { key: 'code', header: 'Code' },
          { key: 'name', header: 'Name' },
          { key: 'printer', header: 'Receipt printer', render: (r) => `${r.hardware.receiptPrinter.mode}${r.hardware.receiptPrinter.host ? ' ' + r.hardware.receiptPrinter.host : ''}${r.hardware.receiptPrinter.printerName ? ' ' + r.hardware.receiptPrinter.printerName : ''}` },
          { key: 'label', header: 'Label printer', render: (r) => r.hardware.labelPrinter.mode },
          { key: 'lastSeenAt', header: 'Status', render: (r) => (online(r) ? <Badge tone="green">Online</Badge> : r.lastSeenAt ? `Seen ${dateTime(r.lastSeenAt)}` : <Badge>Not paired</Badge>) },
          { key: 'appVersion', header: 'App' },
        ]}
      />
      {edit && <TerminalEditor terminal={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function PrinterEditor({ label, value, onChange, kind }: { label: string; value: TerminalPrinterConfig; onChange: (v: TerminalPrinterConfig) => void; kind: 'receipt' | 'label' }) {
  const [printers, setPrinters] = useState<{ name: string }[]>([]);
  useEffect(() => {
    bridge()?.listPrinters().then(setPrinters).catch(() => {});
  }, []);
  const test = async () => {
    try {
      await api('POST', '/devices/test-print', { host: value.host, port: value.port ?? 9100, language: value.language === 'zpl' ? 'zpl' : value.language === 'tspl' ? 'tspl' : 'escpos' });
      toast.ok('Test page sent');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Card title={label}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Connection">
          <Select value={value.mode} onChange={(e) => onChange({ ...value, mode: e.target.value as TerminalPrinterConfig['mode'] })}>
            <option value="none">No printer</option>
            <option value="network">Network (Ethernet / Wi-Fi, port 9100)</option>
            <option value="system">USB / installed printer (desktop till app)</option>
            <option value="browser">Browser print dialog</option>
          </Select>
        </Field>
        <Field label="Printer language">
          <Select value={value.language ?? (kind === 'receipt' ? 'escpos' : 'tspl')} onChange={(e) => onChange({ ...value, language: e.target.value as TerminalPrinterConfig['language'] })}>
            {kind === 'receipt' ? (
              <>
                <option value="escpos">ESC/POS (most thermal receipt printers)</option>
                <option value="html">Driver / HTML (Sinhala & Tamil text, logo)</option>
              </>
            ) : (
              <>
                <option value="tspl">TSPL (TSC, Xprinter, most label printers)</option>
                <option value="zpl">ZPL (Zebra)</option>
                <option value="html">Driver / HTML</option>
              </>
            )}
          </Select>
        </Field>
        {value.mode === 'network' && (
          <>
            <Field label="Printer IP address"><Input value={value.host ?? ''} onChange={(e) => onChange({ ...value, host: e.target.value })} placeholder="192.168.1.50" /></Field>
            <Field label="Port"><Input value={value.port ?? 9100} onChange={(e) => onChange({ ...value, port: Number(e.target.value) })} /></Field>
          </>
        )}
        {value.mode === 'system' && (
          <Field label="Printer name (as installed in Windows)" hint={printers.length ? undefined : 'Open this page in the desktop till app to pick from a list. For raw ESC/POS on Windows, share the printer and use its share name.'} className="col-span-2">
            {printers.length ? (
              <Select value={value.printerName ?? ''} onChange={(e) => onChange({ ...value, printerName: e.target.value })}>
                <option value="">Choose</option>
                {printers.map((p) => <option key={p.name}>{p.name}</option>)}
              </Select>
            ) : (
              <Input value={value.printerName ?? ''} onChange={(e) => onChange({ ...value, printerName: e.target.value })} />
            )}
          </Field>
        )}
        {kind === 'receipt' && (
          <Field label="Paper width">
            <Select value={value.paperWidth ?? 80} onChange={(e) => onChange({ ...value, paperWidth: Number(e.target.value) as 58 | 80 })}>
              <option value={80}>80 mm</option>
              <option value={58}>58 mm</option>
            </Select>
          </Field>
        )}
      </div>
      {value.mode === 'network' && value.host && (
        <Button size="sm" variant="secondary" className="mt-3" onClick={test}>
          Print test page
        </Button>
      )}
    </Card>
  );
}

function TerminalEditor({ terminal, onClose }: { terminal: Partial<TerminalRow>; onClose: () => void }) {
  const qc = useQueryClient();
  const branches = useBranches();
  const [t, setT] = useState<Partial<TerminalRow>>(terminal);
  const hw = t.hardware ?? {
    receiptPrinter: { mode: 'browser', language: 'escpos', port: 9100, paperWidth: 80 },
    labelPrinter: { mode: 'none', language: 'tspl', port: 9100 },
    cashDrawer: { enabled: true, viaPrinter: true },
    customerDisplay: { enabled: false },
    scanner: { mode: 'keyboard' },
    scale: { enabled: false },
  };
  const setHw = (patch: Partial<TerminalHardware>) => setT({ ...t, hardware: { ...hw, ...patch } as TerminalHardware });
  const save = async () => {
    try {
      const body = { branchId: t.branchId, code: t.code, name: t.name, isActive: t.isActive !== false, hardware: hw };
      if (t.id) await api('PUT', `/terminals/${t.id}`, body);
      else await api('POST', '/terminals', body);
      toast.ok('Till saved. The till picks up changes the next time it signs in.');
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Modal title={t.id ? `Till ${t.name}` : 'New till'} onClose={onClose} size="xl" footer={<Button onClick={save} disabled={!t.branchId || !t.code || !t.name}>Save</Button>}>
      <div className="mb-4 grid grid-cols-3 gap-3">
        <Field label="Branch">
          <Select value={t.branchId ?? ''} disabled={!!t.id || !!useSession.getState().user?.branchId} onChange={(e) => setT({ ...t, branchId: e.target.value })}>
            <option value="">Choose</option>
            {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Code" hint="Short, used in bill numbers, e.g. T1"><Input value={t.code ?? ''} onChange={(e) => setT({ ...t, code: e.target.value.toUpperCase() })} /></Field>
        <Field label="Name"><Input value={t.name ?? ''} onChange={(e) => setT({ ...t, name: e.target.value })} /></Field>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <PrinterEditor kind="receipt" label="Receipt printer" value={hw.receiptPrinter} onChange={(v) => setHw({ receiptPrinter: v })} />
        <PrinterEditor kind="label" label="Label printer" value={hw.labelPrinter} onChange={(v) => setHw({ labelPrinter: v })} />
        <Card title="Other devices">
          <Check label="Cash drawer connected to the receipt printer" checked={hw.cashDrawer.enabled} onChange={(v) => setHw({ cashDrawer: { enabled: v, viaPrinter: true } })} />
          <Check label="Customer display (second screen)" checked={hw.customerDisplay.enabled} onChange={(v) => setHw({ customerDisplay: { enabled: v } })} />
          <p className="mt-2 text-xs text-slate-500">
            Barcode scanners: use USB scanners in keyboard mode with Enter as the suffix (factory default on most). Several scanners on one till all work. Weighing scales: set the scale to print EAN-13 labels with prefix 20-29, see Settings, Scale barcodes.
          </p>
        </Card>
        <Card title="Status">
          <Check label="Till is active" checked={t.isActive !== false} onChange={(v) => setT({ ...t, isActive: v })} />
          {t.lastSeenAt && <p className="text-sm">Last seen {dateTime(t.lastSeenAt)} {t.appVersion && `(app ${t.appVersion})`}</p>}
        </Card>
      </div>
    </Modal>
  );
}

// ---------- Settings ----------

type SettingsTab = 'brand' | 'sales' | 'receipt' | 'loyalty' | 'scale' | 'labels' | 'shifts';

function LicenceCard() {
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const q = useQuery({
    queryKey: ['licence'],
    queryFn: () => api<{ required: boolean; expired: boolean; licence: { shopName: string; shopId: string; edition: string; branches: number; expires: string | null } | null }>('GET', '/licence'),
  });
  if (!q.data?.required) return null;
  const l = q.data.licence;
  const install = async () => {
    try {
      await api('PUT', '/licence', { code });
      toast.ok('Licence installed');
      setCode('');
      void qc.invalidateQueries({ queryKey: ['licence'] });
      void qc.invalidateQueries({ queryKey: ['settings'] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Card className="mb-4 max-w-3xl" title="Licence">
      <p className="text-sm">
        {l
          ? `${l.shopName} · ${l.edition} · ${l.branches} branch(es) · ${l.expires ? `${q.data.expired ? 'EXPIRED' : 'valid to'} ${l.expires}` : 'no end date'} · shop id ${l.shopId}`
          : 'No licence installed. Bills are marked as an unlicensed copy.'}
      </p>
      <div className="mt-3 flex gap-2">
        <Input placeholder="Paste a licence code" value={code} onChange={(e) => setCode(e.target.value)} />
        <Button onClick={install} disabled={!code}>
          Install
        </Button>
      </div>
    </Card>
  );
}

export function SettingsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<ShopSettings & { _meta: { mode: string; masterDataLocked: boolean } }>('GET', '/settings') });
  const [s, setS] = useState<ShopSettings | null>(null);
  const [tab, setTab] = useState<SettingsTab>('brand');
  useEffect(() => {
    if (q.data) setS(mergeSettings(DEFAULT_SETTINGS, q.data));
  }, [q.data]);
  if (!s || !q.data) return <Spinner />;
  const locked = q.data._meta.masterDataLocked;
  const save = async () => {
    try {
      await api('PUT', '/settings', s);
      toast.ok('Settings saved');
      document.documentElement.style.setProperty('--brand', s.brand.primaryColor);
      void qc.invalidateQueries({ queryKey: ['settings'] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const set = <K extends keyof ShopSettings>(k: K, patch: Partial<ShopSettings[K]>) => setS({ ...s, [k]: { ...s[k], ...patch } });
  const num = (v: string) => (v === '' ? 0 : Number(v));
  const lines = (v: string) => v.split('\n').map((x) => x.trimEnd()).filter(Boolean);
  return (
    <div>
      <PageHeader title="Settings" subtitle={locked ? 'This branch server follows head office. Change settings in the HQ back office.' : undefined} actions={!locked && <Button onClick={save}>Save settings</Button>} />
      <LicenceCard />
      <Tabs
        tabs={[
          { id: 'brand', label: 'Shop & brand' },
          { id: 'sales', label: 'Sales rules' },
          { id: 'receipt', label: 'Receipt' },
          { id: 'loyalty', label: 'Loyalty' },
          { id: 'scale', label: 'Scale barcodes' },
          { id: 'labels', label: 'Labels' },
          { id: 'shifts', label: 'Shifts' },
        ]}
        value={tab}
        onChange={setTab}
      />
      <fieldset disabled={locked} className="max-w-3xl">
        {tab === 'brand' && (
          <Card>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Shop name"><Input value={s.brand.shopName} onChange={(e) => set('brand', { shopName: e.target.value })} /></Field>
              <Field label="Registered company name"><Input value={s.brand.legalName ?? ''} onChange={(e) => set('brand', { legalName: e.target.value })} /></Field>
              <Field label="Brand colour"><Input type="color" value={s.brand.primaryColor} onChange={(e) => set('brand', { primaryColor: e.target.value })} /></Field>
              <Field label="VAT registration number"><Input value={s.brand.taxId ?? ''} onChange={(e) => set('brand', { taxId: e.target.value })} /></Field>
              <Field label="Phone"><Input value={s.brand.phone ?? ''} onChange={(e) => set('brand', { phone: e.target.value })} /></Field>
              <Field label="Email"><Input value={s.brand.email ?? ''} onChange={(e) => set('brand', { email: e.target.value })} /></Field>
              <Field label="Head office address (one line each)" className="col-span-2"><Textarea rows={3} value={s.brand.addressLines.join('\n')} onChange={(e) => set('brand', { addressLines: lines(e.target.value) })} /></Field>
              <Field label="Currency code"><Input value={s.locale.currency} onChange={(e) => set('locale', { currency: e.target.value })} /></Field>
              <Field label="Currency symbol"><Input value={s.locale.currencySymbol} onChange={(e) => set('locale', { currencySymbol: e.target.value })} /></Field>
              <Field label="Time zone"><Input value={s.locale.timezone} onChange={(e) => set('locale', { timezone: e.target.value })} /></Field>
              <Field label="Tax name"><Input value={s.tax.label} onChange={(e) => set('tax', { label: e.target.value })} /></Field>
            </div>
            <Check label="Shelf prices include VAT" checked={s.tax.pricesIncludeTax} onChange={(v) => set('tax', { pricesIncludeTax: v })} />
          </Card>
        )}
        {tab === 'sales' && (
          <Card>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Most a cashier can discount without a manager (%)"><Input value={s.sales.maxCashierDiscountPercent} onChange={(e) => set('sales', { maxCashierDiscountPercent: num(e.target.value) })} /></Field>
              <Field label="Refunds above this need a manager (Rs)" hint="0 means every refund needs a manager"><Input value={s.sales.refundApprovalLimit} onChange={(e) => set('sales', { refundApprovalLimit: num(e.target.value) })} /></Field>
              <Field label="Returns accepted for (days)" hint="Older bills need a manager. 0 = no limit"><Input value={s.sales.returnWindowDays} onChange={(e) => set('sales', { returnWindowDays: num(e.target.value) })} /></Field>
              <Field label="Round cash totals to" hint="0 = no rounding, 0.5, 1, 5...">
                <Input value={s.sales.cashRounding} onChange={(e) => set('sales', { cashRounding: num(e.target.value) })} />
              </Field>
            </div>
            <Check label="Allow selling when stock shows zero" hint="Recommended: the shelf is right more often than the system" checked={s.sales.allowNegativeStock} onChange={(v) => set('sales', { allowNegativeStock: v })} />
            <Check label="Print receipt by default" checked={s.sales.printReceiptByDefault} onChange={(v) => set('sales', { printReceiptByDefault: v })} />
            <h4 className="mt-3 text-sm font-semibold">Payment methods on the till</h4>
            <div className="flex flex-wrap gap-4">
              {['CASH', 'CARD', 'QR', 'CREDIT', 'LOYALTY', 'VOUCHER', 'BANK'].map((m) => (
                <Check key={m} label={m} checked={s.sales.paymentMethods.includes(m)} onChange={(v) => set('sales', { paymentMethods: v ? [...s.sales.paymentMethods, m] : s.sales.paymentMethods.filter((x) => x !== m) })} />
              ))}
            </div>
          </Card>
        )}
        {tab === 'receipt' && (
          <Card>
            <Field label="Lines at the top"><Textarea rows={3} value={s.receipt.headerLines.join('\n')} onChange={(e) => set('receipt', { headerLines: lines(e.target.value) })} /></Field>
            <Field label="Lines at the bottom" className="mt-3"><Textarea rows={3} value={s.receipt.footerLines.join('\n')} onChange={(e) => set('receipt', { footerLines: lines(e.target.value) })} /></Field>
            <Check label="Print bill number as a barcode (fast returns)" checked={s.receipt.showBarcode} onChange={(v) => set('receipt', { showBarcode: v })} />
          </Card>
        )}
        {tab === 'loyalty' && (
          <Card>
            <Check label="Loyalty points on" checked={s.loyalty.enabled} onChange={(v) => set('loyalty', { enabled: v })} />
            <div className="mt-2 grid grid-cols-3 gap-3">
              <Field label="Spend (Rs) for 1 point"><Input value={s.loyalty.amountPerPoint} onChange={(e) => set('loyalty', { amountPerPoint: num(e.target.value) })} /></Field>
              <Field label="Value of 1 point (Rs)"><Input value={s.loyalty.pointValue} onChange={(e) => set('loyalty', { pointValue: num(e.target.value) })} /></Field>
              <Field label="Minimum points to redeem"><Input value={s.loyalty.minRedeemPoints} onChange={(e) => set('loyalty', { minRedeemPoints: num(e.target.value) })} /></Field>
            </div>
            <h4 className="mt-4 mb-1 text-sm font-semibold">Membership tiers</h4>
            {s.loyalty.tiers.map((t, i) => (
              <div key={i} className="mb-2 grid grid-cols-[1fr_1fr_1fr_auto] gap-2">
                <Input value={t.name} onChange={(e) => set('loyalty', { tiers: s.loyalty.tiers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                <Input value={t.minSpend} title="Lifetime spend" onChange={(e) => set('loyalty', { tiers: s.loyalty.tiers.map((x, j) => (j === i ? { ...x, minSpend: num(e.target.value) } : x)) })} />
                <Input value={t.multiplier} title="Points multiplier" onChange={(e) => set('loyalty', { tiers: s.loyalty.tiers.map((x, j) => (j === i ? { ...x, multiplier: num(e.target.value) } : x)) })} />
                <Button variant="ghost" onClick={() => set('loyalty', { tiers: s.loyalty.tiers.filter((_, j) => j !== i) })}>×</Button>
              </div>
            ))}
            <p className="text-xs text-slate-500">Columns: name, lifetime spend to reach it, points multiplier.</p>
            <Button size="sm" variant="secondary" onClick={() => set('loyalty', { tiers: [...s.loyalty.tiers, { name: 'New tier', minSpend: 0, multiplier: 1 }] })}>Add tier</Button>
          </Card>
        )}
        {tab === 'scale' && (
          <Card>
            <p className="mb-3 text-sm text-slate-600">For weighing scales that print barcode labels (CAS, DIGI, Mettler Toledo...). Example with defaults: 20 12345 01250 C = PLU 12345, 1.250 kg.</p>
            <Check label="Read scale barcodes" checked={s.scale.enabled} onChange={(v) => set('scale', { enabled: v })} />
            <div className="grid grid-cols-2 gap-3">
              <Field label="Prefixes (comma separated)"><Input value={s.scale.prefixes.join(',')} onChange={(e) => set('scale', { prefixes: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /></Field>
              <Field label="Embedded value">
                <Select value={s.scale.valueType} onChange={(e) => set('scale', { valueType: e.target.value as 'WEIGHT' | 'PRICE', valueDecimals: e.target.value === 'WEIGHT' ? 3 : 2 })}>
                  <option value="WEIGHT">Weight</option>
                  <option value="PRICE">Price</option>
                </Select>
              </Field>
              <Field label="PLU digits"><Input value={s.scale.itemCodeLength} onChange={(e) => set('scale', { itemCodeLength: num(e.target.value) })} /></Field>
              <Field label="Value digits"><Input value={s.scale.valueLength} onChange={(e) => set('scale', { valueLength: num(e.target.value) })} /></Field>
              <Field label="Decimal places in value"><Input value={s.scale.valueDecimals} onChange={(e) => set('scale', { valueDecimals: num(e.target.value) })} /></Field>
            </div>
          </Card>
        )}
        {tab === 'labels' && (
          <Card>
            {(['product', 'shelf'] as const).map((k) => (
              <div key={k} className="mb-4">
                <h4 className="mb-1 text-sm font-semibold">{k === 'product' ? 'Product sticker' : 'Shelf label'}</h4>
                <div className="grid grid-cols-4 gap-2">
                  <Field label="Width mm"><Input value={s.labels[k].widthMm} onChange={(e) => set('labels', { [k]: { ...s.labels[k], widthMm: num(e.target.value) } })} /></Field>
                  <Field label="Height mm"><Input value={s.labels[k].heightMm} onChange={(e) => set('labels', { [k]: { ...s.labels[k], heightMm: num(e.target.value) } })} /></Field>
                  <Field label="Printer DPI">
                    <Select value={s.labels[k].dpi} onChange={(e) => set('labels', { [k]: { ...s.labels[k], dpi: Number(e.target.value) as 203 | 300 } })}>
                      <option value={203}>203</option>
                      <option value={300}>300</option>
                    </Select>
                  </Field>
                  <Field label="Columns on A4"><Input value={s.labels[k].sheetColumns ?? 4} onChange={(e) => set('labels', { [k]: { ...s.labels[k], sheetColumns: num(e.target.value) } })} /></Field>
                </div>
                <div className="flex gap-4">
                  <Check label="Shop name" checked={s.labels[k].showShopName} onChange={(v) => set('labels', { [k]: { ...s.labels[k], showShopName: v } })} />
                  <Check label="Price" checked={s.labels[k].showPrice} onChange={(v) => set('labels', { [k]: { ...s.labels[k], showPrice: v } })} />
                  <Check label="MRP" checked={s.labels[k].showMrp} onChange={(v) => set('labels', { [k]: { ...s.labels[k], showMrp: v } })} />
                  <Check label="Barcode" checked={s.labels[k].showBarcode} onChange={(v) => set('labels', { [k]: { ...s.labels[k], showBarcode: v } })} />
                </div>
              </div>
            ))}
            <Field label="Prefix for in-store barcodes" hint="2 or 3 digits; 2xx codes never clash with maker barcodes"><Input value={s.labels.internalBarcodePrefix} onChange={(e) => set('labels', { internalBarcodePrefix: e.target.value })} /></Field>
          </Card>
        )}
        {tab === 'shifts' && (
          <Card>
            <Check label="Cashiers must open a shift before selling" checked={s.shifts.requireOpenShift} onChange={(v) => set('shifts', { requireOpenShift: v })} />
            <Check label="Blind close: cashiers count cash without seeing the expected amount" checked={s.shifts.blindClose} onChange={(v) => set('shifts', { blindClose: v })} />
            <Field label="Usual opening float (Rs)" className="mt-2 w-60"><Input value={s.shifts.defaultOpeningFloat} onChange={(e) => set('shifts', { defaultOpeningFloat: num(e.target.value) })} /></Field>
          </Card>
        )}
      </fieldset>
    </div>
  );
}

// ---------- Sync ----------

export function SyncPage() {
  const can = useCan();
  const qc = useQueryClient();
  const branches = useBranches();
  const status = useQuery({ queryKey: ['sync-status'], queryFn: () => api<SyncStatus>('GET', '/sync/status'), refetchInterval: 10_000 });
  const nodes = useQuery({ queryKey: ['sync-nodes'], enabled: status.data?.mode === 'central', queryFn: () => api<{ branchId: string; code: string; name: string; lastSeenAt: string | null; lastIp: string | null; syncEnabled: boolean }[]>('GET', '/sync/nodes') });
  const [key, setKey] = useState<{ branchCode: string; syncKey: string } | null>(null);
  const [branchId, setBranchId] = useState('');
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true);
    try {
      await api('POST', '/sync/run');
      void qc.invalidateQueries({ queryKey: ['sync-status'] });
      toast.ok('Sync finished');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRunning(false);
    }
  };
  const makeKey = async () => {
    try {
      setKey(await api('POST', '/sync/nodes', { branchId }));
      void nodes.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const s = status.data;
  if (!s) return <Spinner />;
  return (
    <div>
      <PageHeader title="Sync" />
      {s.mode === 'branch' ? (
        <Card className="max-w-xl" title="This branch server">
          {!s.enabled ? (
            <p className="text-sm">Running on its own (no HQ_URL / SYNC_KEY set in the server .env file).</p>
          ) : (
            <div className="space-y-1 text-sm">
              <p>Head office: {s.hqUrl}</p>
              <p>Connection: {s.online ? <Badge tone="green">Connected</Badge> : <Badge tone="red">Offline. Selling continues, data is sent when the line is back.</Badge>}</p>
              <p>Changes waiting to send: <b>{s.pendingOutbox}</b></p>
              <p>Last received from HQ: {dateTime(s.lastPullAt)}</p>
              <p>Last sent to HQ: {dateTime(s.lastPushAt)}</p>
              {s.lastError && <p className="text-red-600">Last error: {s.lastError}</p>}
              {can('sync:run') && <Button className="mt-2" loading={running} onClick={run}>Sync now</Button>}
            </div>
          )}
        </Card>
      ) : (
        <>
          <p className="mb-3 text-sm text-slate-600">This is the head office server. Branches with their own local server connect here with a sync key.</p>
          <Table
            rows={nodes.data ?? []}
            columns={[
              { key: 'name', header: 'Branch', render: (r) => `${r.name} (${r.code})` },
              { key: 'lastSeenAt', header: 'Last sync', render: (r) => (r.lastSeenAt ? dateTime(r.lastSeenAt) : 'Never') },
              { key: 'status', header: 'Status', render: (r) => (!r.syncEnabled ? <Badge>Off</Badge> : r.lastSeenAt && Date.now() - new Date(r.lastSeenAt).getTime() < 3 * 60_000 ? <Badge tone="green">Live</Badge> : <Badge tone="amber">Not recent</Badge>) },
              { key: 'lastIp', header: 'From IP' },
            ]}
          />
          {can('sync:run') && (
            <Card className="mt-4 max-w-xl" title="Connect a branch server">
              <div className="flex items-end gap-2">
                <Field label="Branch" className="flex-1">
                  <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    <option value="">Choose</option>
                    {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </Select>
                </Field>
                <Button disabled={!branchId} onClick={makeKey}>Create sync key</Button>
              </div>
              <p className="mt-2 text-xs text-slate-500">Making a new key replaces the old one for that branch.</p>
            </Card>
          )}
          {key && (
            <Modal title="Sync key created" onClose={() => setKey(null)}>
              <p className="mb-2 text-sm">Put these lines in the branch server's .env file and restart it. The key is shown only once.</p>
              <pre className="rounded bg-slate-900 p-3 text-xs text-white select-all">{`SERVER_MODE=branch\nBRANCH_CODE=${key.branchCode}\nHQ_URL=${location.origin}\nSYNC_KEY=${key.syncKey}`}</pre>
            </Modal>
          )}
        </>
      )}
    </div>
  );
}

// ---------- Audit ----------

export function AuditPage() {
  const branchId = useBranchScope();
  const [from, setFrom] = useState(toInputDate(daysAgo(7)));
  const [to, setTo] = useState(toInputDate(new Date()));
  const [view, setView] = useState<unknown>(null);
  return (
    <div>
      <PageHeader title="Audit log" subtitle="Who did what: logins, price changes, voids, refunds, approvals, cash movements." />
      <PagedTable<{ id: string; createdAt: string; action: string; entity: string | null; userName: string | null; data: unknown }>
        path="/audit"
        params={{ branchId, from, to: endOfDay(to) }}
        searchPlaceholder="Action, e.g. VOID"
        onRowClick={(r) => setView(r.data)}
        toolbar={<DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />}
        columns={[
          { key: 'createdAt', header: 'When', render: (r) => dateTime(r.createdAt) },
          { key: 'userName', header: 'User' },
          { key: 'action', header: 'Action', render: (r) => <Badge tone={/VOID|FAILED|CONFLICT|REJECTED|MISMATCH/.test(r.action) ? 'red' : 'gray'}>{r.action}</Badge> },
          { key: 'entity', header: 'Record' },
          { key: 'data', header: 'Details', render: (r) => <span className="line-clamp-1 max-w-md text-xs text-slate-500">{r.data ? JSON.stringify(r.data) : ''}</span> },
        ]}
      />
      {view !== null && (
        <Modal title="Details" onClose={() => setView(null)}>
          <pre className="overflow-x-auto text-xs">{JSON.stringify(view, null, 2)}</pre>
        </Modal>
      )}
    </div>
  );
}
