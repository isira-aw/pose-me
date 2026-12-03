/**
 * Role based access control.
 *
 * The matrix below is the single source of truth for who can do what. The
 * server enforces it on every endpoint and the web app uses the same data to
 * hide menus and buttons. Edit ACCESS_MATRIX to change access for a role.
 */

export const ROLES = [
  'OWNER',
  'BRANCH_MANAGER',
  'CASHIER',
  'INVENTORY_MANAGER',
  'ACCOUNTANT',
  'DEVELOPER',
] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  OWNER: 'Owner',
  BRANCH_MANAGER: 'Branch manager',
  CASHIER: 'Cashier',
  INVENTORY_MANAGER: 'Inventory manager',
  ACCOUNTANT: 'Accountant',
  DEVELOPER: 'Developer',
};

export type AccessLevel =
  | 'FULL'
  | 'LIMITED'
  | 'VIEW'
  | 'APPLY'
  | 'OWN_SHIFT'
  | 'STOCK'
  | 'FINANCIAL'
  | 'NONE';

/** Every action that can be checked, grouped by module. */
export const MODULE_ACTIONS = {
  dashboard: ['view', 'view_financial'],
  sales: ['view', 'create', 'hold', 'void', 'discount', 'price_override', 'reprint'],
  products: ['view', 'manage', 'view_cost'],
  inventory: ['view', 'adjust', 'transfer', 'count'],
  purchasing: ['view', 'manage', 'receive', 'pay'],
  customers: ['view', 'create', 'manage', 'adjust_points', 'credit'],
  labels: ['view', 'print', 'design'],
  returns: ['view', 'create', 'approve'],
  promotions: ['view', 'apply', 'manage'],
  employees: ['view', 'manage', 'attendance'],
  cash: ['view', 'open_shift', 'close_shift', 'pay_in_out', 'expenses', 'reconcile'],
  reports: ['sales', 'financial', 'stock', 'own_shift', 'all_branches'],
  branches: ['view', 'edit_own', 'manage'],
  system: ['view', 'devices', 'settings', 'audit'],
  sync: ['view', 'run'],
} as const;

export type Module = keyof typeof MODULE_ACTIONS;
export type ActionOf<M extends Module> = (typeof MODULE_ACTIONS)[M][number];
export type Permission = { [M in Module]: `${M}:${ActionOf<M>}` }[Module];

export const MODULE_LABELS: Record<Module, string> = {
  dashboard: 'Dashboard',
  sales: 'Sales & billing',
  products: 'Products & categories',
  inventory: 'Inventory management',
  purchasing: 'Purchasing & suppliers',
  customers: 'Customers & loyalty',
  labels: 'Barcode & label printing',
  returns: 'Returns & refunds',
  promotions: 'Promotions & discounts',
  employees: 'Employee management',
  cash: 'Expenses & cash management',
  reports: 'Reports & analytics',
  branches: 'Branch management',
  system: 'System & hardware configuration',
  sync: 'Synchronization monitoring',
};

/** The access matrix agreed for v1. */
export const ACCESS_MATRIX: Record<Module, Record<Role, AccessLevel>> = {
  dashboard:  { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'LIMITED',   INVENTORY_MANAGER: 'FULL',    ACCOUNTANT: 'FULL',      DEVELOPER: 'FULL' },
  sales:      { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'FULL',      INVENTORY_MANAGER: 'NONE',    ACCOUNTANT: 'VIEW',      DEVELOPER: 'FULL' },
  products:   { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'VIEW',      INVENTORY_MANAGER: 'FULL',    ACCOUNTANT: 'VIEW',      DEVELOPER: 'FULL' },
  inventory:  { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'NONE',      INVENTORY_MANAGER: 'FULL',    ACCOUNTANT: 'VIEW',      DEVELOPER: 'FULL' },
  purchasing: { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'NONE',      INVENTORY_MANAGER: 'FULL',    ACCOUNTANT: 'VIEW',      DEVELOPER: 'FULL' },
  customers:  { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'LIMITED',   INVENTORY_MANAGER: 'NONE',    ACCOUNTANT: 'VIEW',      DEVELOPER: 'FULL' },
  labels:     { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'LIMITED',   INVENTORY_MANAGER: 'FULL',    ACCOUNTANT: 'NONE',      DEVELOPER: 'FULL' },
  returns:    { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'LIMITED',   INVENTORY_MANAGER: 'NONE',    ACCOUNTANT: 'VIEW',      DEVELOPER: 'FULL' },
  promotions: { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'APPLY',     INVENTORY_MANAGER: 'NONE',    ACCOUNTANT: 'VIEW',      DEVELOPER: 'FULL' },
  employees:  { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'NONE',      INVENTORY_MANAGER: 'NONE',    ACCOUNTANT: 'NONE',      DEVELOPER: 'FULL' },
  cash:       { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'LIMITED',   INVENTORY_MANAGER: 'NONE',    ACCOUNTANT: 'FULL',      DEVELOPER: 'FULL' },
  reports:    { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'OWN_SHIFT', INVENTORY_MANAGER: 'STOCK',   ACCOUNTANT: 'FINANCIAL', DEVELOPER: 'FULL' },
  branches:   { OWNER: 'FULL', BRANCH_MANAGER: 'LIMITED', CASHIER: 'NONE',      INVENTORY_MANAGER: 'NONE',    ACCOUNTANT: 'NONE',      DEVELOPER: 'FULL' },
  system:     { OWNER: 'FULL', BRANCH_MANAGER: 'LIMITED', CASHIER: 'NONE',      INVENTORY_MANAGER: 'LIMITED', ACCOUNTANT: 'NONE',      DEVELOPER: 'FULL' },
  sync:       { OWNER: 'FULL', BRANCH_MANAGER: 'FULL',    CASHIER: 'NONE',      INVENTORY_MANAGER: 'NONE',    ACCOUNTANT: 'NONE',      DEVELOPER: 'FULL' },
};

/**
 * What each non-FULL level grants inside a module. FULL grants every action
 * and NONE grants nothing, so they are not listed.
 */
const LEVEL_ACTIONS: { [M in Module]?: Partial<Record<AccessLevel, ActionOf<M>[]>> } = {
  dashboard: { LIMITED: ['view'] },
  sales: { VIEW: ['view'] },
  products: { VIEW: ['view'] },
  inventory: { VIEW: ['view'] },
  purchasing: { VIEW: ['view'] },
  customers: { LIMITED: ['view', 'create'], VIEW: ['view'] },
  labels: { LIMITED: ['view', 'print'] },
  returns: { LIMITED: ['view', 'create'], VIEW: ['view'] },
  promotions: { APPLY: ['view', 'apply'], VIEW: ['view'] },
  cash: { LIMITED: ['open_shift', 'close_shift', 'pay_in_out'] },
  reports: { OWN_SHIFT: ['own_shift'], STOCK: ['stock'], FINANCIAL: ['sales', 'financial', 'all_branches', 'own_shift'] },
  branches: { LIMITED: ['view', 'edit_own'] },
  system: { LIMITED: ['view', 'devices'] },
};

/**
 * Actions a cashier may start but which need a manager PIN (supervisor
 * override) to complete. Thresholds live in system settings.
 */
export const SUPERVISOR_ACTIONS: Permission[] = [
  'sales:void',
  'sales:price_override',
  'returns:approve',
  'cash:pay_in_out',
];

/** Roles that see every branch. Everyone else is limited to their own branch. */
export const ALL_BRANCH_ROLES: Role[] = ['OWNER', 'DEVELOPER', 'ACCOUNTANT'];

export function permissionsForRole(role: Role): Permission[] {
  const out: Permission[] = [];
  for (const mod of Object.keys(MODULE_ACTIONS) as Module[]) {
    const level = ACCESS_MATRIX[mod][role];
    if (level === 'NONE') continue;
    const actions: readonly string[] =
      level === 'FULL'
        ? MODULE_ACTIONS[mod]
        : ((LEVEL_ACTIONS[mod] as Record<string, string[]> | undefined)?.[level] ?? []);
    for (const a of actions) out.push(`${mod}:${a}` as Permission);
  }
  return out;
}

export interface PermissionSubject {
  role: Role;
  extraPermissions?: string[] | null;
  deniedPermissions?: string[] | null;
}

export function effectivePermissions(user: PermissionSubject): Set<string> {
  const set = new Set<string>(permissionsForRole(user.role));
  for (const p of user.extraPermissions ?? []) set.add(p);
  for (const p of user.deniedPermissions ?? []) set.delete(p);
  return set;
}

export function can(user: PermissionSubject | Set<string>, permission: Permission): boolean {
  const set = user instanceof Set ? user : effectivePermissions(user);
  return set.has(permission);
}

export function canAccessModule(user: PermissionSubject | Set<string>, mod: Module): boolean {
  const set = user instanceof Set ? user : effectivePermissions(user);
  for (const p of set) if (p.startsWith(mod + ':')) return true;
  return false;
}
