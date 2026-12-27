// Clipboard helper for user-initiated non-vault text only (usernames, the agent
// connection config the design explicitly asks to copy). Vault secret values are
// copied exclusively by the backend through `credential_copy_field`; never pass a
// password, TOTP secret, recovery code, API key, license key or master password here.
export async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
