import { create } from 'zustand';
import type { AuthUser } from '@pos/shared';

export interface TerminalInfo {
  id: string;
  code: string;
  name: string;
  branchId: string;
  branchCode?: string;
  branchName?: string;
}

interface SessionState {
  token: string | null;
  user: AuthUser | null;
  terminalToken: string | null;
  terminal: TerminalInfo | null;
  setLogin(token: string, user: AuthUser): void;
  logout(): void;
  setTerminal(token: string | null, terminal: TerminalInfo | null): void;
}

const KEY = 'pos.session';

function load(): Pick<SessionState, 'token' | 'user' | 'terminalToken' | 'terminal'> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '') ?? {};
  } catch {
    return { token: null, user: null, terminalToken: null, terminal: null };
  }
}

export const useSession = create<SessionState>((set, get) => {
  const save = () => {
    const { token, user, terminalToken, terminal } = get();
    localStorage.setItem(KEY, JSON.stringify({ token, user, terminalToken, terminal }));
  };
  const initial = load();
  return {
    token: initial.token ?? null,
    user: initial.user ?? null,
    terminalToken: initial.terminalToken ?? null,
    terminal: initial.terminal ?? null,
    setLogin(token, user) {
      set({ token, user });
      save();
    },
    logout() {
      set({ token: null, user: null });
      save();
    },
    setTerminal(terminalToken, terminal) {
      set({ terminalToken, terminal });
      save();
    },
  };
});

export function can(permission: string): boolean {
  return !!useSession.getState().user?.permissions.includes(permission);
}

export function useCan() {
  const user = useSession((s) => s.user);
  return (...perms: string[]) => !!user && perms.some((p) => user.permissions.includes(p));
}
