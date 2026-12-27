import type { AiChatActionProposal, CredentialKind, SoftwareStatus, SoftwareType, TaskPriority, TaskRepeat } from '@/api/types';

const ACTION_BLOCK_RE = /```workspace-action\s*\n([\s\S]*?)```/gi;

function asString(v: unknown, maxLen = 4000): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function asStringArray(v: unknown, maxItems = 12): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const list = v
    .map((x) => (typeof x === 'string' ? x.trim() : ''))
    .filter(Boolean)
    .slice(0, maxItems);
  return list.length > 0 ? list : undefined;
}

function normalizeAction(raw: unknown): AiChatActionProposal | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind;

  if (kind === 'create_note') {
    const title = asString(obj.title, 200);
    const bodyMd = asString(obj.bodyMd ?? obj.body, 40_000);
    if (!title || !bodyMd) return null;
    return {
      kind: 'create_note',
      title,
      bodyMd,
      tags: asStringArray(obj.tags),
    };
  }

  if (kind === 'append_note') {
    const itemId = asString(obj.itemId, 120);
    const contentMd = asString(obj.contentMd ?? obj.content, 20_000);
    if (!itemId || !contentMd) return null;
    return {
      kind: 'append_note',
      itemId,
      heading: asString(obj.heading, 120),
      contentMd,
      suggestedTitle: asString(obj.suggestedTitle, 200),
      addTags: asStringArray(obj.addTags),
    };
  }

  if (kind === 'create_task') {
    const title = asString(obj.title, 200);
    if (!title) return null;
    const priority = (['low', 'medium', 'high'].includes(String(obj.priority))
      ? String(obj.priority)
      : 'medium') as TaskPriority;
    const repeat = (['none', 'daily', 'weekly', 'monthly'].includes(String(obj.repeat))
      ? String(obj.repeat)
      : 'none') as TaskRepeat;
    return {
      kind: 'create_task',
      title,
      notes: asString(obj.notes, 2000),
      priority,
      dueAt: asString(obj.dueAt, 64) ?? null,
      remindAt: asString(obj.remindAt, 64) ?? null,
      repeat,
    };
  }

  if (kind === 'create_software') {
    const name = asString(obj.name, 120);
    if (!name) return null;
    const softwareType = (['desktop', 'web', 'extension', 'ai'].includes(String(obj.softwareType))
      ? String(obj.softwareType)
      : 'desktop') as SoftwareType;
    const status = (['want', 'using', 'deprecated'].includes(String(obj.status))
      ? String(obj.status)
      : 'want') as SoftwareStatus;
    return {
      kind: 'create_software',
      name,
      softwareType,
      website: asString(obj.website, 500),
      purpose: asString(obj.purpose, 1000),
      status,
    };
  }

  if (kind === 'save_credential') {
    const serviceName = asString(obj.serviceName ?? obj.name, 120);
    if (!serviceName) return null;
    const kindHint = asString(obj.kindHint ?? obj.credentialKind, 40) as CredentialKind | undefined;
    // Never accept any secret/password field from AI output.
    return {
      kind: 'save_credential',
      serviceName,
      kindHint: kindHint ?? 'login',
      loginUrl: asString(obj.loginUrl ?? obj.website, 500),
      username: asString(obj.username, 200),
      note: asString(obj.note, 500),
    };
  }

  return null;
}

/**
 * Extracts structured `workspace-action` fenced JSON blocks from an LLM reply
 * and returns clean display Markdown + validated action proposals.
 */
export function parseAiChatOutput(rawContent: string): { reply: string; actions: AiChatActionProposal[] } {
  const actions: AiChatActionProposal[] = [];
  const reply = rawContent
    .replace(ACTION_BLOCK_RE, (_match, jsonBody: string) => {
      try {
        const parsed: unknown = JSON.parse(jsonBody.trim());
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const normalized = normalizeAction(item);
          if (normalized) actions.push(normalized);
        }
      } catch {
        // Ignore malformed model action blocks gracefully.
      }
      return '';
    })
    .trim();
  return { reply: reply || rawContent.trim(), actions };
}
