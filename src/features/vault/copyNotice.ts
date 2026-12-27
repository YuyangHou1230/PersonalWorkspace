// Tracks whether the user chose "不再提示" for the full clipboard copy notice.
// Only a boolean UI preference is stored (never any secret value).
const STORAGE_KEY = 'pw.ui.copyNoticeDismissed';

export function isCopyNoticeDismissed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissCopyNotice(): void {
  try {
    localStorage.setItem(STORAGE_KEY, '1');
  } catch {
    // storage unavailable: ignore
  }
}

export function resetCopyNoticeDismissed(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
