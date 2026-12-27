// One-shot in-memory transfer when a note's body is converted into a vault secure note.
// Deliberately NOT a store / query cache / storage / URL: the vault form consumes it once
// into its local secret state and the module drops the reference.
export interface SecureNoteTransfer {
  noteId: string;
  title: string;
  body: string;
}

let pending: SecureNoteTransfer | null = null;

export function setSecureNoteTransfer(value: SecureNoteTransfer): void {
  pending = value;
}

export function peekSecureNoteTransfer(): SecureNoteTransfer | null {
  return pending;
}

export function takeSecureNoteTransfer(): SecureNoteTransfer | null {
  const value = pending;
  pending = null;
  return value;
}

export function clearSecureNoteTransfer(): void {
  pending = null;
}

// Non-secret cleanup reminder (note id only) keyed by the newly created credential id.
// In-memory only: the original note must be deleted manually after explicit confirmation.
const originalNoteByCredential = new Map<string, string>();

export function rememberOriginalNoteCleanup(credentialId: string, noteId: string): void {
  originalNoteByCredential.set(credentialId, noteId);
}

export function peekOriginalNoteCleanup(credentialId: string): string | null {
  return originalNoteByCredential.get(credentialId) ?? null;
}

export function clearOriginalNoteCleanup(credentialId: string): void {
  originalNoteByCredential.delete(credentialId);
}
