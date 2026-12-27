import type { CredentialKind } from '@/api/types';
import { t } from '@/i18n';

/** UI-only kinds kept by mockClient for browser walkthroughs. */
export const CREDENTIAL_KINDS: CredentialKind[] = [
  'website',
  'app',
  'wifi',
  'api',
  'server',
  'license',
  'secure_note',
];

/** Real Tauri mode: 1:1 with the backend CredentialKind enum (contract 4.7). */
export const BACKEND_CREDENTIAL_KINDS: CredentialKind[] = [
  'login',
  'api_key',
  'server',
  'license',
  'secure_note',
  'other',
];

const GENERIC_META_FIELDS: MetaFieldKey[] = ['serviceName', 'url', 'username', 'bindingNote', 'notes'];
const GENERIC_SECRET_FIELDS = ['password', 'recovery_codes', 'secret_note'];

/**
 * Secret field layout per kind. `login` uses the website/app field set; `other` and
 * unknown/legacy kinds use the generic set (never the Wi-Fi specific fields).
 */
export const KIND_SECRET_FIELDS: Record<string, string[]> = {
  website: GENERIC_SECRET_FIELDS,
  app: GENERIC_SECRET_FIELDS,
  login: GENERIC_SECRET_FIELDS,
  other: GENERIC_SECRET_FIELDS,
  wifi: ['password'],
  api: ['api_key'],
  api_key: ['api_key'],
  server: ['password', 'private_key'],
  license: ['license_key'],
  secure_note: ['body'],
};

export function secretFieldsForKind(kind: CredentialKind): string[] {
  return KIND_SECRET_FIELDS[kind] ?? GENERIC_SECRET_FIELDS;
}

export function kindLabel(kind: CredentialKind): string {
  const key = `vault.kind.${kind}`;
  const label = t(key);
  // Unknown/legacy backend values are displayed verbatim (never guessed).
  return label === key ? String(kind) : label;
}

export function secretFieldLabel(field: string): string {
  if (field.startsWith('custom:')) return field.slice('custom:'.length);
  return t(`vault.secretField.${field}`);
}

export function historyFieldLabel(field: string): string {
  return t(`vault.field.${field}`);
}

/** Primary secret field used by the list's "copy password" hover action. */
export function primarySecretField(kind: CredentialKind): string {
  if (kind === 'api' || kind === 'api_key') return 'api_key';
  if (kind === 'license') return 'license_key';
  if (kind === 'secure_note') return 'body';
  return 'password';
}

export function isValidKind(
  value: string | null,
  allowed: readonly CredentialKind[] = CREDENTIAL_KINDS,
): value is CredentialKind {
  return value !== null && (allowed as string[]).includes(value);
}

export type MetaFieldKey =
  | 'serviceName'
  | 'username'
  | 'url'
  | 'bindingNote'
  | 'notes'
  | 'keyName'
  | 'host'
  | 'port'
  | 'version'
  | 'expiresAt'
  | 'encryption'
  | 'softwareId';

export function metaFieldsForKind(kind: CredentialKind): MetaFieldKey[] {
  switch (kind) {
    case 'website':
    case 'app':
    case 'login':
    case 'other':
      return GENERIC_META_FIELDS;
    case 'wifi':
      return ['serviceName', 'encryption', 'notes'];
    case 'api':
    case 'api_key':
      return ['serviceName', 'url', 'keyName', 'notes'];
    case 'server':
      return ['serviceName', 'host', 'port', 'username', 'notes'];
    case 'license':
      return ['serviceName', 'softwareId', 'version', 'expiresAt', 'notes'];
    case 'secure_note':
      return ['serviceName'];
    default:
      return GENERIC_META_FIELDS;
  }
}

export interface CredentialFieldCapabilities {
  credentialExtraFields: boolean;
  credentialSoftwareAssociation: boolean;
}

/**
 * Fields the backend contract can actually persist. When `credentialExtraFields`
 * is false (real Tauri backend), unsupported inputs are hidden instead of letting
 * the user type values that would be silently dropped on save.
 * - login uses the website/app field set; other/unknown use generic fields (no Wi-Fi fields);
 * - server: host/port are merged into the login URL (e.g. ssh://host:22);
 * - wifi encryption, api key name/purpose, license version/expiry are hidden in real mode.
 */
export function visibleMetaFields(kind: CredentialKind, caps: CredentialFieldCapabilities): MetaFieldKey[] {
  const extra = caps.credentialExtraFields;
  switch (kind) {
    case 'website':
    case 'app':
    case 'login':
    case 'other':
      return GENERIC_META_FIELDS;
    case 'wifi':
      return extra ? ['serviceName', 'encryption', 'notes'] : ['serviceName', 'notes'];
    case 'api':
    case 'api_key':
      return extra ? ['serviceName', 'url', 'keyName', 'notes'] : ['serviceName', 'url', 'notes'];
    case 'server':
      return extra ? ['serviceName', 'host', 'port', 'username', 'notes'] : ['serviceName', 'url', 'username', 'notes'];
    case 'license':
      return [
        'serviceName',
        ...(caps.credentialSoftwareAssociation ? (['softwareId'] as MetaFieldKey[]) : []),
        ...(extra ? (['version', 'expiresAt'] as MetaFieldKey[]) : []),
        'notes',
      ];
    case 'secure_note':
      return ['serviceName'];
    default:
      return GENERIC_META_FIELDS;
  }
}

export function metaFieldLabel(kind: CredentialKind, key: MetaFieldKey): string {
  if (key === 'serviceName') {
    if (kind === 'wifi') return t('vault.ssidLabel');
    if (kind === 'license') return t('vault.softwareNameLabel');
    if (kind === 'secure_note') return t('vault.noteTitleLabel');
    return t('vault.nameLabel');
  }
  switch (key) {
    case 'username':
      return t('vault.usernameLabel');
    case 'url':
      return t('vault.urlLabel');
    case 'bindingNote':
      return t('vault.bindingNoteLabel');
    case 'notes':
      return t('vault.notesLabel');
    case 'keyName':
      return t('vault.keyNameLabel');
    case 'host':
      return t('vault.hostLabel');
    case 'port':
      return t('vault.portLabel');
    case 'version':
      return t('vault.versionLabel');
    case 'expiresAt':
      return t('vault.expiresAtLabel');
    case 'encryption':
      return t('vault.encryptionLabel');
    case 'softwareId':
      return t('vault.softwareLabel');
  }
}

export function isMetaRequired(key: MetaFieldKey): boolean {
  return key === 'serviceName';
}

export function isMetaTextarea(key: MetaFieldKey): boolean {
  return key === 'notes' || key === 'bindingNote';
}
