import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SCRYPT_PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function randomId(prefix = '') {
  const uuid = crypto.randomUUID();
  return prefix ? `${prefix}-${uuid}` : uuid;
}

export function deriveKey(password, saltHex) {
  const salt = Buffer.from(saltHex, 'hex');
  return crypto.scryptSync(password, salt, 32, SCRYPT_PARAMS);
}

export function encryptBuffer(keyBuf, plainText, aad = '') {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const enc = Buffer.concat([cipher.update(Buffer.from(plainText, 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: enc.toString('base64'),
  };
}

export function decryptBuffer(keyBuf, payload, aad = '') {
  const iv = Buffer.from(payload.iv, 'base64');
  const tag = Buffer.from(payload.tag, 'base64');
  const ciphertext = Buffer.from(payload.ciphertext, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
  if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString('utf8');
}

export function createVaultEnvelope(masterPassword) {
  const salt = crypto.randomBytes(32).toString('hex');
  const dek = crypto.randomBytes(32);
  const kek = deriveKey(masterPassword, salt);
  try {
    const wrapped = encryptBuffer(kek, dek.toString('base64'), 'vault-dek:v1');
    return {
      dek,
      envelope: {
        version: 1,
        salt,
        ...wrapped,
      },
    };
  } finally {
    kek.fill(0);
  }
}

export function unwrapVaultEnvelope(masterPassword, envelope) {
  const kek = deriveKey(masterPassword, envelope.salt);
  try {
    const dekB64 = decryptBuffer(kek, envelope, 'vault-dek:v1');
    return Buffer.from(dekB64, 'base64');
  } finally {
    kek.fill(0);
  }
}

export function rewrapVaultEnvelope(newMasterPassword, dek) {
  const salt = crypto.randomBytes(32).toString('hex');
  const kek = deriveKey(newMasterPassword, salt);
  try {
    const wrapped = encryptBuffer(kek, dek.toString('base64'), 'vault-dek:v1');
    return {
      version: 1,
      salt,
      ...wrapped,
    };
  } finally {
    kek.fill(0);
  }
}

/**
 * Loads or generates the 32-byte local server key used to encrypt AI provider
 * API keys at rest. Never exposed via API responses.
 */
export function loadOrCreateServerKey(dataDir) {
  if (process.env.PW_SERVER_SECRET) {
    return crypto.createHash('sha256').update(process.env.PW_SERVER_SECRET, 'utf8').digest();
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, '.server-secret.key');
  if (fs.existsSync(keyPath)) {
    const hex = fs.readFileSync(keyPath, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      return Buffer.from(hex, 'hex');
    }
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key.toString('hex'), { mode: 0o600 });
  return key;
}

export function generateStrongPassword(options = {}) {
  const length = Math.min(64, Math.max(8, Number(options.length) || 20));
  const sets = options.sets ?? { lowercase: true, uppercase: true, digits: true, symbols: true };
  const excludeAmbiguous = Boolean(options.excludeAmbiguous);
  const ambiguous = new Set('0OoIl1|`\'"');

  let chars = '';
  if (sets.lowercase !== false) chars += 'abcdefghijklmnopqrstuvwxyz';
  if (sets.uppercase !== false) chars += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  if (sets.digits !== false) chars += '0123456789';
  if (sets.symbols) chars += '!@#$%^&*()-_=+[]{};:,.?';

  const alphabet = Array.from(chars).filter((c) => (!excludeAmbiguous || !ambiguous.has(c)));
  if (alphabet.length === 0) {
    throw new Error('At least one character set is required');
  }
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet[crypto.randomInt(0, alphabet.length)];
  }
  return out;
}
