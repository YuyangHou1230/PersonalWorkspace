export interface MarkdownHeading {
  id: string;
  level: 1 | 2 | 3;
  text: string;
}

function cleanHeadingText(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+#+\s*$/, '')
    .trim();
}

/**
 * Extracts H1-H3 ATX headings from Markdown, skipping fenced code blocks.
 * IDs match the sequential `md-heading-${index}` IDs rendered in MarkdownPreview.
 */
export function extractMarkdownHeadings(md: string): MarkdownHeading[] {
  const lines = String(md ?? '').split(/\r?\n/);
  const headings: MarkdownHeading[] = [];
  let inFence: string | null = null;

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) inFence = marker;
      else if (inFence === marker) inFence = null;
      continue;
    }
    if (inFence) continue;

    const match = line.match(/^(#{1,3})\s+(.+?)\s*$/);
    if (!match) continue;
    const level = match[1].length as 1 | 2 | 3;
    const text = cleanHeadingText(match[2]);
    if (!text) continue;
    headings.push({
      id: `md-heading-${headings.length}`,
      level,
      text,
    });
  }

  return headings;
}

/**
 * Toggles the Nth GFM task list checkbox (`- [ ]` <-> `- [x]`) in Markdown,
 * skipping fenced code blocks.
 */
export function toggleMarkdownTaskAtIndex(md: string, taskIndex: number): string {
  if (taskIndex < 0) return md;
  const eol = md.includes('\r\n') ? '\r\n' : '\n';
  const lines = String(md ?? '').split(/\r?\n/);
  let inFence: string | null = null;
  let seen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) inFence = marker;
      else if (inFence === marker) inFence = null;
      continue;
    }
    if (inFence) continue;

    const m = line.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\](?:\s|$).*)$/);
    if (!m) continue;
    if (seen === taskIndex) {
      const nextMark = m[2] === ' ' ? 'x' : ' ';
      lines[i] = `${m[1]}${nextMark}${m[3]}`;
      return lines.join(eol);
    }
    seen += 1;
  }

  return md;
}
