import * as Switch from '@radix-ui/react-switch';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/api/client';
import { generatePassword, type PasswordGenOptions } from '@/utils/password';
import { useSecretLockGuard } from '@/hooks/useSecretLockGuard';
import { t } from '@/i18n';
import { Dialog } from './Dialog';

export interface PasswordGeneratorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUse: (value: string) => void;
}

const DEFAULT_SETS = { lowercase: true, uppercase: true, digits: true, symbols: true };

export function PasswordGenerator({ open, onOpenChange, onUse }: PasswordGeneratorProps) {
  const [length, setLength] = useState(20);
  const [sets, setSets] = useState(DEFAULT_SETS);
  const [excludeAmbiguous, setExcludeAmbiguous] = useState(false);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState<string | null>(null);
  const genRef = useRef(0);

  const anySet = Object.values(sets).some(Boolean);

  const regenerate = useCallback(async () => {
    if (!anySet) {
      setPreview('');
      setError(t('passwordGen.atLeastOneSet'));
      return;
    }
    const seq = ++genRef.current;
    setError(null);
    const options: PasswordGenOptions = { length, sets, excludeAmbiguous };
    try {
      const result = await api.passwordGenerate(options);
      if (seq === genRef.current) setPreview(result.value);
    } catch {
      const fallback = generatePassword(options);
      if (seq === genRef.current) setPreview(fallback);
    }
  }, [anySet, length, sets, excludeAmbiguous]);

  useEffect(() => {
    if (!open) {
      genRef.current += 1;
      setPreview('');
      setError(null);
      return;
    }
    void regenerate();
  }, [open, regenerate]);

  useEffect(() => () => void (genRef.current += 1), []);

  useSecretLockGuard(() => {
    genRef.current += 1;
    setPreview('');
    onOpenChange(false);
  });

  const toggleSet = (key: keyof typeof DEFAULT_SETS, value: boolean) => {
    setSets((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          genRef.current += 1;
          setPreview('');
        }
        onOpenChange(next);
      }}
      title={t('passwordGen.title')}
      footer={
        <>
          <button type="button" className="btn" onClick={() => void regenerate()}>
            <RefreshCw size={13} aria-hidden="true" />
            {t('passwordGen.regenerate')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!preview || !anySet}
            onClick={() => {
              const value = preview;
              setPreview('');
              onOpenChange(false);
              onUse(value);
            }}
          >
            {t('passwordGen.use')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ marginTop: 4 }}>
        <div>
          <label className="field-label" htmlFor="pwgen-length">
            {t('passwordGen.length', { length })}
          </label>
          <input
            id="pwgen-length"
            type="range"
            min={8}
            max={64}
            value={length}
            onChange={(e) => setLength(Number(e.target.value))}
            style={{ width: '100%' }}
          />
        </div>
        <div className="stack" style={{ gap: 8 }}>
          <SwitchRow label={t('passwordGen.uppercase')} checked={sets.uppercase} onChange={(v) => toggleSet('uppercase', v)} />
          <SwitchRow label={t('passwordGen.lowercase')} checked={sets.lowercase} onChange={(v) => toggleSet('lowercase', v)} />
          <SwitchRow label={t('passwordGen.digits')} checked={sets.digits} onChange={(v) => toggleSet('digits', v)} />
          <SwitchRow label={t('passwordGen.symbols')} checked={sets.symbols} onChange={(v) => toggleSet('symbols', v)} />
          <SwitchRow
            label={t('passwordGen.excludeAmbiguous')}
            checked={excludeAmbiguous}
            onChange={(v) => setExcludeAmbiguous(v)}
          />
        </div>
        <div>
          <div className="field-label">{t('passwordGen.previewLabel')}</div>
          <div
            className="mono"
            aria-label={t('passwordGen.previewLabel')}
            style={{
              marginTop: 4,
              minHeight: 38,
              padding: '6px 10px',
              background: 'var(--surface-2)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-sm)',
              wordBreak: 'break-all',
              fontSize: 14,
            }}
          >
            {preview || (anySet ? '—' : t('passwordGen.atLeastOneSet'))}
          </div>
        </div>
        {error ? <div className="field-error">{error}</div> : null}
      </div>
    </Dialog>
  );
}

function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <span style={{ fontSize: 13 }}>{label}</span>
      <Switch.Root className="switch" checked={checked} onCheckedChange={onChange} aria-label={label}>
        <Switch.Thumb className="switch-thumb" />
      </Switch.Root>
    </div>
  );
}
