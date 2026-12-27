import { Bot, ClipboardPaste, Lock, Pencil, ShieldAlert, Sparkles, Zap } from 'lucide-react';
import type { AiFeature, SensitivityLevel, Source } from '@/api/types';
import { t } from '@/i18n';
import { formatDateTime } from '@/utils/format';

export interface SensitivityBadgeProps {
  level: SensitivityLevel;
  own?: boolean;
  inheritedFrom?: string | null;
}

export function SensitivityBadge({ level, own, inheritedFrom }: SensitivityBadgeProps) {
  const tooltip = own
    ? t('sensitivity.ownSetting')
    : inheritedFrom
      ? t('sensitivity.inheritedFrom', { name: inheritedFrom })
      : t('sensitivity.fromFolderDefault');
  const cls = level === 'secret' ? 'badge-secret' : level === 'private' ? 'badge-private' : 'badge-normal';
  return (
    <span className={`badge ${cls}`} title={tooltip}>
      {level === 'private' ? <Lock size={10} aria-hidden="true" /> : null}
      {level === 'secret' ? <ShieldAlert size={10} aria-hidden="true" /> : null}
      {t(`sensitivity.${level}`)}
    </span>
  );
}

export function SourceBadge({ source, showManual = false }: { source: Source; showManual?: boolean }) {
  if (source.type === 'manual' && !showManual) return null;
  const label =
    source.type === 'agent' ? t('source.agent', { name: source.agentName ?? '' }) : t(`source.${source.type}`);
  const icon =
    source.type === 'agent' ? (
      <Bot size={10} aria-hidden="true" />
    ) : source.type === 'clipboard' ? (
      <ClipboardPaste size={10} aria-hidden="true" />
    ) : source.type === 'capture' ? (
      <Zap size={10} aria-hidden="true" />
    ) : source.type === 'ai' ? (
      <Sparkles size={10} aria-hidden="true" />
    ) : (
      <Pencil size={10} aria-hidden="true" />
    );
  return (
    <span className="badge badge-muted" title={label}>
      {icon}
      {label}
    </span>
  );
}

export interface AiMarkProps {
  editedAt?: string | null;
  feature?: AiFeature | null;
  variant?: 'generated' | 'edited';
}

export function AiMark({ editedAt, feature, variant = 'edited' }: AiMarkProps) {
  if (!editedAt) return null;
  const featureLabel = feature ? t(`aiFeature.${feature}`) : '';
  const tooltip = t('aiMark.tooltip', { time: formatDateTime(editedAt), feature: featureLabel });
  return (
    <span className="badge badge-primary" title={tooltip} data-testid="ai-mark">
      <Sparkles size={10} aria-hidden="true" />
      {variant === 'generated' ? t('aiMark.generated') : t('aiMark.edited')}
    </span>
  );
}
