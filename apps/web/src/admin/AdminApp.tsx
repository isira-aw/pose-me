import { useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { create } from 'zustand';
import type { LoginResponse } from '@pos/shared';
import { api, errorMessage, isDesktopShell, serverUrl, setServerUrl } from '../lib/api';
import { useCan, useSession } from '../lib/session';
import { Button, Card, cx, Field, Input, Select, toast } from '../components/ui';
import { Dashboard } from './pages/Dashboard';
import { ProductsPage, CategoriesPage, PromotionsPage, LabelsPage } from './pages/Catalog';
import { StockPage, MovementsPage, AdjustmentsPage, TransfersPage } from './pages/Inventory';
import { SuppliersPage, OrdersPage, ReceiptsPage, SupplierReturnsPage } from './pages/Purchasing';
import { CustomersPage } from './pages/Customers';
import { SalesPage, ReturnsPage } from './pages/Sales';
import { ShiftsPage, ExpensesPage } from './pages/Cash';
import { ReportsPage } from './pages/Reports';
import { EmployeesPage, AttendancePage } from './pages/Staff';
import { BranchesPage, TerminalsPage, SettingsPage, SyncPage, AuditPage } from './pages/System';

export interface Branch {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  syncEnabled: boolean;
  address: string | null;
  phone: string | null;
}

/** The branch an owner is looking at in the back office ("" = all). */
export const useAdminBranch = create<{ branchId: string; set(b: string): void }>((set) => ({
  branchId: localStorage.getItem('pos.adminBranch') ?? '',
  set: (branchId) => {
    localStorage.setItem('pos.adminBranch', branchId);
    set({ branchId });
  },
}));

export function useBranches() {
  return useQuery({ queryKey: ['branches'], queryFn: () => api<Branch[]>('GET', '/branches'), staleTime: 60_000 });
}

/** Branch id for queries: the user's own branch, or the owner's choice. */
export function useBranchScope(): string | undefined {
  const user = useSession((s) => s.user);
  const chosen = useAdminBranch((s) => s.branchId);
  return user?.branchId ?? (chosen || undefined);
}

const NAV: { group: string; items: { to: string; label: string; perms: string[] }[] }[] = [
  { group: '', items: [{ to: 'dashboard', label: 'Dashboard', perms: ['dashboard:view'] }] },
  {
    group: 'Sales',
    items: [
      { to: 'sales', label: 'Bills', perms: ['sales:view'] },
      { to: 'returns', label: 'Returns', perms: ['returns:view'] },
      { to: 'customers', label: 'Customers', perms: ['customers:view'] },
    ],
  },
  {
    group: 'Catalogue',
    items: [
      { to: 'products', label: 'Products', perms: ['products:view'] },
      { to: 'categories', label: 'Categories', perms: ['products:view'] },
      { to: 'promotions', label: 'Promotions', perms: ['promotions:view'] },
      { to: 'labels', label: 'Labels & barcodes', perms: ['labels:print'] },
    ],
  },
  {
    group: 'Inventory',
    items: [
      { to: 'stock', label: 'Stock levels', perms: ['inventory:view', 'reports:stock'] },
      { to: 'movements', label: 'Stock movements', perms: ['inventory:view'] },
      { to: 'adjustments', label: 'Adjustments & counts', perms: ['inventory:view'] },
      { to: 'transfers', label: 'Transfers', perms: ['inventory:view'] },
    ],
  },
  {
    group: 'Purchasing',
    items: [
      { to: 'suppliers', label: 'Suppliers', perms: ['purchasing:view'] },
      { to: 'orders', label: 'Purchase orders', perms: ['purchasing:view'] },
      { to: 'grn', label: 'Goods received', perms: ['purchasing:view'] },
      { to: 'supplier-returns', label: 'Returns & payments', perms: ['purchasing:view'] },
    ],
  },
  {
    group: 'Money',
    items: [
      { to: 'shifts', label: 'Shifts & cash-up', perms: ['cash:view', 'cash:reconcile', 'reports:own_shift', 'reports:financial'] },
      { to: 'expenses', label: 'Expenses', perms: ['cash:expenses', 'cash:view'] },
      { to: 'reports', label: 'Reports', perms: ['reports:sales', 'reports:financial', 'reports:stock'] },
    ],
  },
  {
    group: 'Staff',
    items: [
      { to: 'employees', label: 'Employees', perms: ['employees:view'] },
      { to: 'attendance', label: 'Attendance', perms: ['employees:attendance'] },
    ],
  },
  {
    group: 'System',
    items: [
      { to: 'branches', label: 'Branches', perms: ['branches:view', 'branches:manage'] },
      { to: 'terminals', label: 'Tills & devices', perms: ['system:view', 'system:devices'] },
      { to: 'settings', label: 'Settings', perms: ['system:settings'] },
      { to: 'sync', label: 'Sync', perms: ['sync:view'] },
      { to: 'audit', label: 'Audit log', perms: ['system:audit'] },
    ],
  },
];

export function AdminApp() {
  const { token, user } = useSession();
  useEffect(() => {
    api<{ brand: { primaryColor: string; shopName: string } }>('GET', '/auth/public-info', undefined, { token: null })
      .then((i) => {
        document.documentElement.style.setProperty('--brand', i.brand.primaryColor);
        document.title = `${i.brand.shopName} back office`;
      })
      .catch(() => {});
  }, []);
  if (!token || !user) return <AdminLogin />;
  return <Layout />;
}

function AdminLogin() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState(serverUrl());
  const info = useQuery({ queryKey: ['public-info', url], queryFn: () => api<{ brand: { shopName: string }; mode: string; branch: { name: string } | null }>('GET', '/auth/public-info', undefined, { token: null }), retry: 0 });
  const login = async () => {
    setBusy(true);
    try {
      const r = await api<LoginResponse>('POST', '/auth/login', { username, password }, { token: null });
      useSession.getState().setLogin(r.accessToken, r.user);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-slate-800 to-slate-950 p-6">
      <Card className="w-full max-w-sm">
        <div className="mb-4 text-center">
          <div className="text-2xl font-bold">{info.data?.brand.shopName ?? 'Back office'}</div>
          <div className="text-sm text-slate-500">
            {info.data ? (info.data.mode === 'central' ? 'Head office server' : `Branch server · ${info.data.branch?.name ?? ''}`) : info.isError ? 'Server not reachable' : ''}
          </div>
        </div>
        <div className="space-y-3">
          {(info.isError || isDesktopShell()) && (
            <Field label="Server address">
              <Input value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => { setServerUrl(url || null); void info.refetch(); }} />
            </Field>
          )}
          <Field label="Username">
            <Input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
          </Field>
          <Field label="Password">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && login()} />
          </Field>
          <Button className="w-full" size="lg" loading={busy} onClick={login}>
            Sign in
          </Button>
          <ForgotPassword />
          <Link to="/pos" className="block text-center text-sm text-slate-500 underline">
            Go to the till
          </Link>
        </div>
      </Card>
    </div>
  );
}

function ForgotPassword() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const reset = async () => {
    try {
      const r = await api<{ username: string }>('POST', '/auth/reset-password', { code, password }, { token: null });
      toast.ok(`Password changed for ${r.username}. Sign in with it now.`);
      setOpen(false);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  if (!open) {
    return (
      <button type="button" className="block w-full text-center text-sm text-slate-500 underline" onClick={() => setOpen(true)}>
        Forgot password?
      </button>
    );
  }
  return (
    <div className="space-y-3 border-t pt-3">
      <p className="text-sm text-slate-500">Contact us for a reset code, then choose a new password.</p>
      <Field label="Reset code">
        <Input value={code} onChange={(e) => setCode(e.target.value)} />
      </Field>
      <Field label="New password (8 or more characters)">
        <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Button className="w-full" onClick={reset} disabled={!code || password.length < 8}>
        Set new password
      </Button>
    </div>
  );
}

function Layout() {
  const user = useSession((s) => s.user)!;
  const can = useCan();
  const nav = useNavigate();
  const branches = useBranches();
  const { branchId, set } = useAdminBranch();
  const [open, setOpen] = useState(false);
  const first = NAV.flatMap((g) => g.items).find((i) => can(...i.perms));
  return (
    <div className="flex h-full">
      <aside className={cx('no-print fixed inset-y-0 left-0 z-40 w-60 shrink-0 overflow-y-auto bg-slate-900 text-slate-200 transition-transform lg:static lg:translate-x-0', open ? 'translate-x-0' : '-translate-x-full')}>
        <div className="px-4 py-4">
          <div className="font-bold text-white">Back office</div>
          <div className="text-xs text-slate-400">
            {user.fullName} · {user.role.replace('_', ' ').toLowerCase()}
          </div>
        </div>
        <nav className="px-2 pb-6">
          {NAV.map((g) => {
            const items = g.items.filter((i) => can(...i.perms));
            if (!items.length) return null;
            return (
              <div key={g.group} className="mb-3">
                {g.group && <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{g.group}</div>}
                {items.map((i) => (
                  <NavLink key={i.to} to={i.to} onClick={() => setOpen(false)} className={({ isActive }) => cx('block rounded-md px-3 py-1.5 text-sm', isActive ? 'bg-brand text-white' : 'hover:bg-slate-800')}>
                    {i.label}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print flex items-center gap-3 border-b bg-white px-4 py-2">
          <button className="lg:hidden" onClick={() => setOpen(!open)}>
            ☰
          </button>
          {!user.branchId && (
            <Select className="w-56" value={branchId} onChange={(e) => set(e.target.value)}>
              <option value="">All branches</option>
              {branches.data?.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.code})
                </option>
              ))}
            </Select>
          )}
          {user.branchId && <span className="text-sm text-slate-600">Branch: {branches.data?.find((b) => b.id === user.branchId)?.name}</span>}
          <div className="ml-auto flex items-center gap-2">
            {useSession.getState().terminalToken && can('sales:create') && (
              <Button size="sm" variant="secondary" onClick={() => nav('/pos')}>
                Till
              </Button>
            )}
            <ChangePassword />
            <Button size="sm" variant="ghost" onClick={() => useSession.getState().logout()}>
              Sign out
            </Button>
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto p-4 lg:p-6">
          <Routes>
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="sales" element={<SalesPage />} />
            <Route path="returns" element={<ReturnsPage />} />
            <Route path="customers" element={<CustomersPage />} />
            <Route path="products" element={<ProductsPage />} />
            <Route path="categories" element={<CategoriesPage />} />
            <Route path="promotions" element={<PromotionsPage />} />
            <Route path="labels" element={<LabelsPage />} />
            <Route path="stock" element={<StockPage />} />
            <Route path="movements" element={<MovementsPage />} />
            <Route path="adjustments" element={<AdjustmentsPage />} />
            <Route path="transfers" element={<TransfersPage />} />
            <Route path="suppliers" element={<SuppliersPage />} />
            <Route path="orders" element={<OrdersPage />} />
            <Route path="grn" element={<ReceiptsPage />} />
            <Route path="supplier-returns" element={<SupplierReturnsPage />} />
            <Route path="shifts" element={<ShiftsPage />} />
            <Route path="expenses" element={<ExpensesPage />} />
            <Route path="reports" element={<ReportsPage />} />
            <Route path="employees" element={<EmployeesPage />} />
            <Route path="attendance" element={<AttendancePage />} />
            <Route path="branches" element={<BranchesPage />} />
            <Route path="terminals" element={<TerminalsPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="sync" element={<SyncPage />} />
            <Route path="audit" element={<AuditPage />} />
            <Route path="*" element={first ? <Navigate to={first.to} replace /> : <p>Your account has no back office access.</p>} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const save = async () => {
    try {
      await api('POST', '/auth/change-password', { current, next });
      toast.ok('Password changed');
      setOpen(false);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  if (!open)
    return (
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        Password
      </Button>
    );
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
      <Card title="Change password" className="w-80">
        <div className="space-y-3">
          <Field label="Current password">
            <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </Field>
          <Field label="New password" hint="At least 8 characters">
            <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={next.length < 8}>
              Save
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
