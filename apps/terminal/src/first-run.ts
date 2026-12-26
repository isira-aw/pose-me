/** What the setup screen asks for, and the shop file made from the answers. */
export interface SetupAnswers {
  mode: 'main' | 'extra' | 'restore';
  shopName?: string;
  password?: string;
  pin?: string;
}

export function checkAnswers(a: SetupAnswers): string | null {
  if (a.mode !== 'main') return null;
  if (!a.shopName?.trim()) return 'Enter the shop name.';
  if ((a.password ?? '').length < 8) return 'The password needs at least 8 characters.';
  if (a.password === 'ChangeMe123!') return 'Choose your own password.';
  if (!/^\d{4,8}$/.test(a.pin ?? '')) return 'The PIN must be 4 to 8 digits.';
  return null;
}

type Template = { settings?: Record<string, any> } & Record<string, unknown>;

/** One shop, one branch, no demo details. */
export function buildShopConfig(template: Template, a: SetupAnswers) {
  const name = a.shopName!.trim();
  const settings = template.settings ?? {};
  return {
    ...template,
    settings: {
      ...settings,
      brand: { shopName: name, primaryColor: settings.brand?.primaryColor ?? '#0f766e', addressLines: [] },
      receipt: { ...settings.receipt, headerLines: [], footerLines: ['Thank you, come again!'] },
    },
    branches: [{ code: 'MAIN', name }],
    terminals: [1, 2, 3].map((n) => ({ branch: 'MAIN', code: `T${n}`, name: `Till ${n}` })),
    owner: { username: 'owner', fullName: 'Shop Owner', password: a.password, pin: a.pin },
  };
}
