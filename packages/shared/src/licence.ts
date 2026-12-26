/**
 * What a licence says and what it allows. The signature is checked on the
 * server; these rules are kept here so they can be unit tested.
 * A licence never stops selling.
 */
export interface Licence {
  type: 'licence';
  shopId: string;
  shopName: string;
  edition: 'online' | 'offline';
  /** Highest number of active branches. */
  branches: number;
  /** Last valid day, YYYY-MM-DD. null = no end (offline, one-time purchase). */
  expires: string | null;
  issuedAt: string;
}

/** One-time code, given by us, that lets the owner choose a new password. */
export interface PasswordReset {
  type: 'reset';
  shopId: string;
  username: string;
  expires: string;
  id: string;
}

export const UNLICENSED_NAME = 'UNLICENSED COPY';

export function isLicence(v: unknown): v is Licence {
  const l = v as Licence;
  return (
    !!l && l.type === 'licence' && typeof l.shopId === 'string' && !!l.shopId && typeof l.shopName === 'string' && !!l.shopName.trim() &&
    (l.edition === 'online' || l.edition === 'offline') && Number.isInteger(l.branches) && l.branches >= 1 &&
    (l.expires === null || /^\d{4}-\d{2}-\d{2}$/.test(l.expires))
  );
}

export const isExpired = (expires: string | null, now: Date) => expires !== null && now.toISOString().slice(0, 10) > expires;

/** May this shop use the owner web portal, sync and cloud backup? */
export const cloudAllowed = (l: Licence | null, now: Date) => !!l && l.edition === 'online' && !isExpired(l.expires, now);

export const branchLimit = (l: Licence | null) => (!l ? 1 : l.edition === 'offline' ? 1 : l.branches);

/** Why a new licence cannot replace the current one, or null if it can. */
export function replaceRefusal(current: Licence | null, next: Licence): string | null {
  if (!current) return null;
  if (current.shopId !== next.shopId) return 'This licence belongs to another shop.';
  if (current.edition === 'offline' && next.edition === 'online') return 'This system was moved to offline and cannot go back online.';
  if (next.issuedAt < current.issuedAt) return 'This is an older licence than the one installed.';
  return null;
}
