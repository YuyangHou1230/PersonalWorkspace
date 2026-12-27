import { isCapacitorRuntime, isTauriRuntime } from '@/api/events';

declare const __APP_VERSION__: string | undefined;

export const GITHUB_REPO = 'YuyangHou1230/PersonalWorkspace';
export const CLIENT_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : '0.0.1';
const AUTO_CHECK_KEY = 'pw.autoCheckUpdate';

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  downloadUrl: string;
  downloadName: string | null;
  notes: string;
  publishedAt: string | null;
}

export function getAutoCheckUpdate(): boolean {
  try {
    const raw = window.localStorage.getItem(AUTO_CHECK_KEY);
    if (raw === null) return isCapacitorRuntime() || isTauriRuntime();
    return raw === '1';
  } catch {
    return false;
  }
}

export function setAutoCheckUpdate(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_CHECK_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

function parseSemver(raw: string): [number, number, number] {
  const cleaned = raw.trim().replace(/^v/i, '').split('-')[0];
  const parts = cleaned.split('.').map((p) => Number.parseInt(p, 10) || 0);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/** Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal. */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

interface GitHubAsset {
  name?: string;
  browser_download_url?: string;
}

function pickPlatformAsset(assets: GitHubAsset[]): { url: string; name: string } | null {
  const valid = assets.filter(
    (a): a is { name: string; browser_download_url: string } =>
      typeof a.name === 'string' && typeof a.browser_download_url === 'string',
  );
  if (valid.length === 0) return null;

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
  const isAndroid = isCapacitorRuntime() || ua.includes('android');
  const isWindows = ua.includes('windows') || ua.includes('win64') || ua.includes('win32');

  if (isAndroid) {
    const apk = valid.find((a) => a.name.toLowerCase().endsWith('.apk'));
    if (apk) return { url: apk.browser_download_url, name: apk.name };
  }
  if (isWindows) {
    const exe = valid.find((a) => a.name.toLowerCase().endsWith('.exe'));
    if (exe) return { url: exe.browser_download_url, name: exe.name };
    const msi = valid.find((a) => a.name.toLowerCase().endsWith('.msi'));
    if (msi) return { url: msi.browser_download_url, name: msi.name };
  }
  return null;
}

export async function checkForAppUpdate(repo = GITHUB_REPO): Promise<AppUpdateInfo> {
  const resp = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(10_000),
  });

  if (resp.status === 404) {
    return {
      currentVersion: CLIENT_VERSION,
      latestVersion: CLIENT_VERSION,
      hasUpdate: false,
      releaseUrl: `https://github.com/${repo}/releases`,
      downloadUrl: `https://github.com/${repo}/releases`,
      downloadName: null,
      notes: '',
      publishedAt: null,
    };
  }

  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }

  const data = (await resp.json()) as {
    tag_name?: string;
    html_url?: string;
    body?: string;
    published_at?: string;
    assets?: GitHubAsset[];
  };

  const latestRaw = (data.tag_name || CLIENT_VERSION).replace(/^v/i, '');
  const releaseUrl = data.html_url || `https://github.com/${repo}/releases`;
  const asset = pickPlatformAsset(Array.isArray(data.assets) ? data.assets : []);

  return {
    currentVersion: CLIENT_VERSION,
    latestVersion: latestRaw,
    hasUpdate: compareSemver(latestRaw, CLIENT_VERSION) > 0,
    releaseUrl,
    downloadUrl: asset?.url ?? releaseUrl,
    downloadName: asset?.name ?? null,
    notes: typeof data.body === 'string' ? data.body.trim().slice(0, 1200) : '',
    publishedAt: data.published_at ?? null,
  };
}
