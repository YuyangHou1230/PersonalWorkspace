export function normalizeAccelerator(event: KeyboardEvent): string | null {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Meta');

  const code = event.code || '';
  let key = '';
  if (code.startsWith('Key')) key = code.slice(3);
  else if (code.startsWith('Digit')) key = code.slice(5);
  else if (code === 'Space') key = 'Space';
  else if (code.startsWith('Arrow')) key = code.slice(5);
  else if (code === 'Comma') key = ',';
  else if (code === 'Period') key = '.';
  else if (code === 'Enter') key = 'Enter';
  else if (code === 'Tab') key = 'Tab';
  else if (/^F\d{1,2}$/.test(code)) key = code;
  else if (event.key && event.key.length === 1) key = event.key.toUpperCase();

  if (!key) return null;
  parts.push(key);
  return parts.join('+');
}

export function acceleratorHasModifier(accelerator: string): boolean {
  return /(^|\+)(Ctrl|Alt)(\+|$)/.test(accelerator);
}
