import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ACCESS_MATRIX, AccessLevel, Module, MODULE_ACTIONS, MODULE_LABELS, ROLE_LABELS, ROLES, Role } from '@pos/shared';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { dateTime, toInputDate, daysAgo } from '../../lib/format';
import { Badge, Button, Check, Field, Input, Modal, PageHeader, Select, Tabs, toast } from '../../components/ui';
import { PagedTable, Table } from '../../components/DataTable';
import { useBranches, useBranchScope } from '../AdminApp';
import { DateRange, endOfDay } from './Sales';

interface UserRow {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  branchId: string | null;
  branchCode: string | null;
  phone: string | null;
  email: string | null;
  employeeCode: string | null;
  isActive: boolean;
  hasPin: boolean;
  lastLoginAt: string | null;
  extraPermissions: string[];
  deniedPermissions: string[];
}

const LEVEL_TEXT: Record<AccessLevel, string> = { FULL: '✓', LIMITED: 'Limited', VIEW: 'View', APPLY: 'Apply only', OWN_SHIFT: 'Own shift', STOCK: 'Stock', FINANCIAL: 'Financial', NONE: '—' };

export function EmployeesPage() {
  const can = useCan();
  const branchId = useBranchScope();
  const [tab, setTab] = useState<'staff' | 'matrix'>('staff');
  const [edit, setEdit] = useState<Partial<UserRow> & { password?: string; pin?: string } | null>(null);
  return (
    <div>
      <PageHeader title="Employees" actions={can('employees:manage') && <Button onClick={() => setEdit({ role: 'CASHIER', isActive: true, branchId: branchId ?? null, extraPermissions: [], deniedPermissions: [] })}>Add employee</Button>} />
      <Tabs tabs={[{ id: 'staff', label: 'Staff' }, { id: 'matrix', label: 'Role access' }]} value={tab} onChange={setTab} />
      {tab === 'staff' ? (
        <PagedTable<UserRow>
          path="/users"
          params={{ branchId }}
          searchPlaceholder={null}
          onRowClick={(r) => can('employees:manage') && setEdit(r)}
          columns={[
            { key: 'fullName', header: 'Name' },
            { key: 'username', header: 'Username' },
            { key: 'role', header: 'Role', render: (r) => ROLE_LABELS[r.role] },
            { key: 'branchCode', header: 'Branch', render: (r) => r.branchCode ?? 'All' },
            { key: 'hasPin', header: 'Till PIN', render: (r) => (r.hasPin ? 'Set' : <Badge tone="amber">None</Badge>) },
            { key: 'lastLoginAt', header: 'Last login', render: (r) => dateTime(r.lastLoginAt) },
            { key: 'isActive', header: '', render: (r) => !r.isActive && <Badge tone="red">Disabled</Badge> },
          ]}
        />
      ) : (
        <AccessMatrix />
      )}
      {edit && <UserEditor user={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function AccessMatrix() {
  const mods = Object.keys(ACCESS_MATRIX) as Module[];
  return (
    <Table
      rows={mods.map((m) => ({ id: m, m }))}
      columns={[
        { key: 'm', header: 'Module', render: (r) => MODULE_LABELS[r.m] },
        ...ROLES.map((role) => ({ key: role, header: ROLE_LABELS[role], align: 'center' as const, render: (r: { m: Module }) => LEVEL_TEXT[ACCESS_MATRIX[r.m][role]] })),
      ]}
    />
  );
}

function UserEditor({ user, onClose }: { user: Partial<UserRow> & { password?: string; pin?: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useSession((s) => s.user)!;
  const branches = useBranches();
  const [u, setU] = useState(user);
  const [advanced, setAdvanced] = useState(false);
  const allPerms = Object.entries(MODULE_ACTIONS).flatMap(([m, a]) => a.map((x) => `${m}:${x}`));
  const save = async () => {
    try {
      const body = {
        username: u.username,
        fullName: u.fullName,
        role: u.role,
        branchId: u.branchId || null,
        phone: u.phone || null,
        email: u.email || null,
        employeeCode: u.employeeCode || null,
        isActive: u.isActive !== false,
        extraPermissions: u.extraPermissions ?? [],
        deniedPermissions: u.deniedPermissions ?? [],
        ...(u.password ? { password: u.password } : {}),
        ...(u.pin ? { pin: u.pin } : {}),
      };
      if (u.id) await api('PUT', `/users/${u.id}`, body);
      else await api('POST', '/users', body);
      toast.ok('Saved');
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const roles = ROLES.filter((r) => me.role === 'OWNER' || me.role === 'DEVELOPER' || !['OWNER', 'DEVELOPER', 'ACCOUNTANT'].includes(r));
  const toggle = (list: string[] | undefined, p: string) => ((list ?? []).includes(p) ? (list ?? []).filter((x) => x !== p) : [...(list ?? []), p]);
  return (
    <Modal title={u.id ? `Edit ${u.fullName}` : 'New employee'} onClose={onClose} size="lg" footer={<Button onClick={save} disabled={!u.username || !u.fullName || (!u.id && !u.password)}>Save</Button>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Full name"><Input value={u.fullName ?? ''} onChange={(e) => setU({ ...u, fullName: e.target.value })} /></Field>
        <Field label="Username"><Input value={u.username ?? ''} onChange={(e) => setU({ ...u, username: e.target.value.toLowerCase() })} /></Field>
        <Field label="Role">
          <Select value={u.role} onChange={(e) => setU({ ...u, role: e.target.value as Role })}>
            {roles.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </Select>
        </Field>
        <Field label="Branch" hint="Owners, accountants and developers can work across all branches">
          <Select value={u.branchId ?? ''} disabled={!!me.branchId} onChange={(e) => setU({ ...u, branchId: e.target.value || null })}>
            <option value="">All branches</option>
            {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label={u.id ? 'New password (leave empty to keep)' : 'Password'} hint="At least 8 characters"><Input type="password" value={u.password ?? ''} onChange={(e) => setU({ ...u, password: e.target.value })} /></Field>
        <Field label={u.id ? 'New till PIN (leave empty to keep)' : 'Till PIN'} hint="4 to 8 digits, used at the till and for approvals"><Input type="password" inputMode="numeric" value={u.pin ?? ''} onChange={(e) => setU({ ...u, pin: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Phone"><Input value={u.phone ?? ''} onChange={(e) => setU({ ...u, phone: e.target.value })} /></Field>
        <Field label="Employee number"><Input value={u.employeeCode ?? ''} onChange={(e) => setU({ ...u, employeeCode: e.target.value })} /></Field>
      </div>
      <Check label="Active (untick to block sign in)" checked={u.isActive !== false} onChange={(v) => setU({ ...u, isActive: v })} />
      <button className="mt-2 text-sm text-slate-500 underline" onClick={() => setAdvanced(!advanced)}>Extra or removed permissions for this person</button>
      {advanced && (
        <div className="mt-2 max-h-64 overflow-y-auto rounded border p-2 text-xs">
          <div className="grid grid-cols-[1fr_auto_auto] gap-x-4">
            <b>Permission</b><b>Grant</b><b>Remove</b>
            {allPerms.map((p) => (
              <div key={p} className="contents">
                <span>{p}</span>
                <input type="checkbox" checked={(u.extraPermissions ?? []).includes(p)} onChange={() => setU({ ...u, extraPermissions: toggle(u.extraPermissions, p) })} />
                <input type="checkbox" checked={(u.deniedPermissions ?? []).includes(p)} onChange={() => setU({ ...u, deniedPermissions: toggle(u.deniedPermissions, p) })} />
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

export function AttendancePage() {
  const branchId = useBranchScope();
  const [from, setFrom] = useState(toInputDate(daysAgo(7)));
  const [to, setTo] = useState(toInputDate(new Date()));
  const users = useQuery({ queryKey: ['users-list', branchId], queryFn: () => api<{ rows: UserRow[] }>('GET', '/users?pageSize=500' + (branchId ? `&branchId=${branchId}` : '')) });
  const [userId, setUserId] = useState('');
  return (
    <div>
      <PageHeader title="Attendance" subtitle="Staff clock in and out from the till." />
      <PagedTable<{ id: string; fullName: string; clockIn: string; clockOut: string | null; hours: number }>
        path="/attendance"
        params={{ branchId, from, to: endOfDay(to), userId: userId || undefined }}
        searchPlaceholder={null}
        toolbar={
          <>
            <DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />
            <Select className="w-48" value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Everyone</option>
              {users.data?.rows.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
            </Select>
          </>
        }
        columns={[
          { key: 'fullName', header: 'Employee' },
          { key: 'clockIn', header: 'In', render: (r) => dateTime(r.clockIn) },
          { key: 'clockOut', header: 'Out', render: (r) => (r.clockOut ? dateTime(r.clockOut) : <Badge tone="green">Working</Badge>) },
          { key: 'hours', header: 'Hours', align: 'right' },
        ]}
      />
    </div>
  );
}
