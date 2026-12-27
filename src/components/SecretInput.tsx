import { Dice5, Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { useSecretLockGuard } from '@/hooks/useSecretLockGuard';
import { t } from '@/i18n';
import { PasswordGenerator } from './PasswordGenerator';

export interface SecretInputProps {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  placeholder?: string;
  /** Rule 1.2.4: secret inputs default to autoComplete="off"; master passwords use current-password / new-password. */
  autoComplete?: string;
  ariaLabel: string;
  showGenerator?: boolean;
  disabled?: boolean;
  testId?: string;
}

/**
 * Secret input: masked by default, with optional reveal toggle and password generator.
 * The secret value lives only in the parent form's local state.
 */
export function SecretInput({
  value,
  onChange,
  id,
  placeholder,
  autoComplete = 'off',
  ariaLabel,
  showGenerator = false,
  disabled = false,
  testId,
}: SecretInputProps) {
  const [visible, setVisible] = useState(false);
  const [generatorOpen, setGeneratorOpen] = useState(false);

  useSecretLockGuard(() => {
    setVisible(false);
    setGeneratorOpen(false);
    onChange('');
  });

  return (
    <div className="row" style={{ gap: 4, alignItems: 'center' }}>
      <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
        <input
          id={id}
          data-testid={testId}
          className="input"
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={ariaLabel}
          disabled={disabled}
          style={{
            paddingRight: 34,
            fontFamily: visible && value ? 'var(--font-mono)' : undefined,
          }}
        />
        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          style={{ position: 'absolute', right: 2, top: '50%', transform: 'translateY(-50%)' }}
          aria-label={visible ? t('secretInput.hide') : t('secretInput.show')}
          onClick={() => setVisible((v) => !v)}
          disabled={disabled}
          tabIndex={-1}
        >
          {visible ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
        </button>
      </div>
      {showGenerator ? (
        <>
          <button
            type="button"
            className="btn btn-icon"
            aria-label={t('secretInput.generate')}
            title={t('secretInput.generate')}
            onClick={() => setGeneratorOpen(true)}
            disabled={disabled}
          >
            <Dice5 size={15} aria-hidden="true" />
          </button>
          <PasswordGenerator
            open={generatorOpen}
            onOpenChange={setGeneratorOpen}
            onUse={(generated) => {
              onChange(generated);
              setVisible(true);
            }}
          />
        </>
      ) : null}
    </div>
  );
}
