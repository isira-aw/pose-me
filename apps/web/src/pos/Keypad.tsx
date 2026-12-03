import { useEffect, useRef, useState } from 'react';
import { Button, cx, Modal } from '../components/ui';

/** On-screen number pad for touch tills. Physical keyboards work too. */
export function Keypad({ value, onChange, onEnter, allowDecimal = true, masked = false }: { value: string; onChange: (v: string) => void; onEnter?: () => void; allowDecimal?: boolean; masked?: boolean }) {
  const press = (k: string) => {
    if (k === 'C') return onChange('');
    if (k === '⌫') return onChange(value.slice(0, -1));
    if (k === '.' && (!allowDecimal || value.includes('.'))) return;
    onChange(value + k);
  };
  const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', allowDecimal ? '.' : 'C', '0', '⌫'];
  return (
    <div>
      <div className="num mb-3 rounded-xl border-2 border-slate-200 bg-slate-50 px-4 py-3 text-right text-3xl font-bold tracking-wider">
        {masked ? '•'.repeat(value.length) || ' ' : value || '0'}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {keys.map((k) => (
          <button key={k} type="button" onClick={() => press(k)} className="h-14 rounded-xl bg-slate-100 text-2xl font-semibold hover:bg-slate-200 active:bg-slate-300">
            {k}
          </button>
        ))}
      </div>
      {onEnter && (
        <Button size="xl" className="mt-3 w-full" onClick={onEnter}>
          Enter
        </Button>
      )}
    </div>
  );
}

/** Modal that asks for a number (quantity, price, weight, amount). */
export function NumberPrompt({
  title,
  initial = '',
  allowDecimal = true,
  suffix,
  onSubmit,
  onClose,
  extra,
}: {
  title: string;
  initial?: string;
  allowDecimal?: boolean;
  suffix?: string;
  onSubmit: (n: number) => void;
  onClose: () => void;
  extra?: React.ReactNode;
}) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const submit = () => {
    const n = Number(v);
    if (v !== '' && Number.isFinite(n)) onSubmit(n);
  };
  return (
    <Modal title={title} onClose={onClose} size="sm">
      <input
        ref={ref}
        className="sr-only"
        value={v}
        onChange={(e) => setV(e.target.value.replace(allowDecimal ? /[^0-9.]/g : /[^0-9]/g, ''))}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      {extra}
      <Keypad value={v} onChange={setV} onEnter={submit} allowDecimal={allowDecimal} />
      {suffix && <div className="mt-2 text-center text-sm text-slate-500">{suffix}</div>}
    </Modal>
  );
}

export function PinPad({ onSubmit, busy, error }: { onSubmit: (pin: string) => void; busy?: boolean; error?: string | null }) {
  const [pin, setPin] = useState('');
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) setPin((p) => (p.length < 8 ? p + e.key : p));
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
      else if (e.key === 'Enter') setPin((p) => (p.length >= 4 && onSubmit(p), ''));
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onSubmit]);
  return (
    <div className="w-72">
      <Keypad value={pin} onChange={(v) => setPin(v.slice(0, 8))} allowDecimal={false} masked />
      <Button
        size="xl"
        className={cx('mt-3 w-full')}
        loading={busy}
        disabled={pin.length < 4}
        onClick={() => {
          onSubmit(pin);
          setPin('');
        }}
      >
        Sign in
      </Button>
      {error && <p className="mt-2 text-center text-sm font-medium text-red-600">{error}</p>}
    </div>
  );
}
