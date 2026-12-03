import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { AuthUser, LoginResponse } from '@pos/shared';
import { api, errorMessage, isDesktopShell, serverUrl, setServerUrl } from '../lib/api';
import { useSession } from '../lib/session';
import { useCatalog, useSaleQueue } from '../lib/offline';
import { bridge } from '../lib/printing';
import { money } from '../lib/format';
import { Badge, Button, Card, Field, Input, Select, Spinner, toast } from '../components/ui';
import { Keypad, PinPad } from './Keypad';
import { useTill } from './store';
import { PosScreen } from './PosScreen';

/** Till entry point: pairing, cashier sign-in, shift opening, then selling. */
export function PosApp() {
  const { terminalToken, token, user } = useSession();
  const { shift, shiftChecked, loadShift, loadSettings, loadHardware } = useTill();

  // Brand name and colour for the sign-in screen (no login needed).
  useEffect(() => {
    api<{ brand: { shopName: string; primaryColor: string } }>('GET', '/auth/public-info', undefined, { token: null })
      .then((i) => {
        document.documentElement.style.setProperty('--brand', i.brand.primaryColor);
        const s = useTill.getState().settings;
        useTill.setState({ settings: { ...s, brand: { ...s.brand, ...i.brand } } });
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (terminalToken && token) {
      // Settings and till hardware need a signed-in user.
      void loadSettings();
      void loadHardware();
      void loadShift();
      void useCatalog.getState().load();
      void useSaleQueue.getState().refresh().then(() => useSaleQueue.getState().flush());
    }
  }, [terminalToken, token, loadShift, loadSettings, loadHardware]);

  // Keep the price list fresh and resend queued sales.
  useEffect(() => {
    if (!terminalToken || !token) return;
    const t1 = setInterval(() => void useCatalog.getState().load(), 60_000);
    const t2 = setInterval(() => void useSaleQueue.getState().flush(), 15_000);
    const t3 = setInterval(() => void api('POST', '/terminals/heartbeat', { appVersion: bridge()?.version ?? 'web' }).catch(() => {}), 120_000);
    return () => [t1, t2, t3].forEach(clearInterval);
  }, [terminalToken, token]);

  if (!terminalToken) return <PairTill />;
  if (!token || !user) return <CashierLogin />;
  if (!shiftChecked && !shift) return <FullScreen><Spinner /></FullScreen>;
  if (!shift && user.permissions.includes('cash:open_shift')) return <OpenShift />;
  if (!shift) return <FullScreen><Card className="max-w-md">No shift is open on this till and you cannot open one. Ask a manager.<Button className="mt-4" onClick={() => useSession.getState().logout()}>Back</Button></Card></FullScreen>;
  return <PosScreen />;
}

function FullScreen({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-slate-800 to-slate-950 p-6">{children}</div>;
}

/** First-time set-up: connect this device to the server and pick which till it is. */
function PairTill() {
  const [url, setUrl] = useState(serverUrl() || location.origin);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [admin, setAdmin] = useState<LoginResponse | null>(null);
  const [terminals, setTerminals] = useState<{ id: string; code: string; name: string; branchCode: string; branchName: string; lastSeenAt: string | null }[]>([]);
  const [terminalId, setTerminalId] = useState('');

  const login = async () => {
    setBusy(true);
    try {
      if (isDesktopShell() || url !== location.origin) setServerUrl(url);
      const r = await api<LoginResponse>('POST', '/auth/login', { username, password }, { token: null });
      if (!r.user.permissions.includes('system:devices')) throw new Error('Only an owner or manager can set up a till');
      setAdmin(r);
      const t = await api<typeof terminals>('GET', '/terminals', undefined, { token: r.accessToken });
      setTerminals(t.filter((x) => (x as unknown as { isActive: boolean }).isActive !== false));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const pair = async () => {
    setBusy(true);
    try {
      const r = await api<{ terminalToken: string; terminal: { id: string; code: string; name: string; branchId: string; branchCode: string; branchName: string } }>(
        'POST',
        '/auth/pair-terminal',
        { terminalId },
        { token: admin!.accessToken },
      );
      useSession.getState().setTerminal(r.terminalToken, r.terminal);
      toast.ok(`This device is now ${r.terminal.branchName} ${r.terminal.name}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <FullScreen>
      <Card className="w-full max-w-md" title="Set up this till">
        {!admin ? (
          <div className="space-y-3">
            <Field label="Server address" hint="The shop server on your network, e.g. http://192.168.1.10:4000">
              <Input value={url} onChange={(e) => setUrl(e.target.value)} />
            </Field>
            <Field label="Manager username">
              <Input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
            </Field>
            <Field label="Password">
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && login()} />
            </Field>
            <Button className="w-full" size="lg" loading={busy} onClick={login}>
              Continue
            </Button>
            <Link to="/admin" className="block text-center text-sm text-slate-500 underline">
              Open back office instead
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Which till is this device?">
              <Select value={terminalId} onChange={(e) => setTerminalId(e.target.value)}>
                <option value="">Choose a till</option>
                {terminals.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.branchName} ({t.branchCode}) / {t.name} [{t.code}] {t.lastSeenAt ? '- already in use' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="text-xs text-slate-500">Add more tills in Back office, System, Tills and devices.</p>
            <Button className="w-full" size="lg" disabled={!terminalId} loading={busy} onClick={pair}>
              Pair this device
            </Button>
          </div>
        )}
      </Card>
    </FullScreen>
  );
}

function CashierLogin() {
  const terminal = useSession((s) => s.terminal);
  const settings = useTill((s) => s.settings);
  const [userId, setUserId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const users = useQuery({ queryKey: ['terminal-users'], queryFn: () => api<{ id: string; fullName: string; role: string }[]>('GET', '/auth/terminal-users', undefined, { token: null }) });
  const login = async (pin: string) => {
    if (!userId) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api<LoginResponse>('POST', '/auth/pin-login', { userId, pin }, { token: null });
      useSession.getState().setLogin(r.accessToken, r.user as AuthUser);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <FullScreen>
      <div className="w-full max-w-4xl">
        <div className="mb-6 text-center text-white">
          <div className="text-3xl font-bold">{settings.brand.shopName}</div>
          <div className="text-slate-300">
            {terminal?.branchName} · {terminal?.name}
          </div>
        </div>
        <div className="flex flex-col gap-6 rounded-2xl bg-white p-6 shadow-2xl md:flex-row">
          <div className="flex-1">
            <h2 className="mb-3 font-semibold">Who is signing in?</h2>
            {users.isLoading && <Spinner />}
            {users.error && <p className="text-sm text-red-600">{errorMessage(users.error)}</p>}
            <div className="grid max-h-[50vh] grid-cols-2 gap-2 overflow-y-auto">
              {users.data?.map((u) => (
                <button
                  key={u.id}
                  onClick={() => setUserId(u.id)}
                  className={`rounded-xl border-2 p-3 text-left ${userId === u.id ? 'border-brand bg-brand/5' : 'border-slate-200 hover:border-slate-300'}`}
                >
                  <div className="font-semibold">{u.fullName}</div>
                  <div className="text-xs text-slate-500">{u.role.replace('_', ' ').toLowerCase()}</div>
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col items-center">{userId ? <PinPad onSubmit={login} busy={busy} error={err} /> : <p className="mt-10 w-72 text-center text-slate-500">Tap your name, then enter your PIN.</p>}</div>
        </div>
        <div className="mt-4 flex justify-center gap-4 text-sm text-slate-400">
          <Link to="/admin" className="underline">
            Back office
          </Link>
          <button className="underline" onClick={() => confirm('Unpair this device? A manager must pair it again.') && useSession.getState().setTerminal(null, null)}>
            Unpair till
          </button>
        </div>
      </div>
    </FullScreen>
  );
}

function OpenShift() {
  const settings = useTill((s) => s.settings);
  const user = useSession((s) => s.user)!;
  const [v, setV] = useState(String(settings.shifts.defaultOpeningFloat ?? 0));
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      const s = await api<import('./store').Shift>('POST', '/cash/shifts/open', { openingFloat: Number(v) || 0 });
      useTill.getState().setShift({ ...s, userName: user.fullName });
      toast.ok(`Shift ${s.number} opened`);
    } catch (e) {
      toast.error(errorMessage(e));
      void useTill.getState().loadShift();
    } finally {
      setBusy(false);
    }
  };
  return (
    <FullScreen>
      <Card className="w-full max-w-sm" title={`Open shift · ${user.fullName}`}>
        <p className="mb-3 text-sm text-slate-600">Count the cash in the drawer and enter the opening float.</p>
        <Keypad value={v} onChange={setV} onEnter={open} />
        <div className="mt-2 text-center text-sm text-slate-500">Opening float: Rs {money(Number(v) || 0)}</div>
        <div className="mt-3 flex justify-between">
          <Button variant="ghost" onClick={() => useSession.getState().logout()}>
            Sign out
          </Button>
          <Button loading={busy} onClick={open}>
            Open shift
          </Button>
        </div>
        <div className="mt-2 text-center">
          <Badge tone="gray">Shift numbers continue per till</Badge>
        </div>
      </Card>
    </FullScreen>
  );
}
