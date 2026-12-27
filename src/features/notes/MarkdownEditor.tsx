import { useEffect, useState } from 'react';
import CodeMirror, { EditorView } from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';

export interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
}

function detectDarkTheme(): boolean {
  if (typeof document === 'undefined') return false;
  const theme = document.documentElement.dataset.theme;
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false;
}

const EXTENSIONS = [markdown(), EditorView.lineWrapping];

export function MarkdownEditor({ value, onChange, ariaLabel }: MarkdownEditorProps) {
  const [isDark, setIsDark] = useState(detectDarkTheme);

  useEffect(() => {
    const sync = () => setIsDark(detectDarkTheme());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const mq =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    mq?.addEventListener('change', sync);
    return () => {
      observer.disconnect();
      mq?.removeEventListener('change', sync);
    };
  }, []);

  return (
    <div role="group" aria-label={ariaLabel} data-testid="markdown-editor" style={{ height: '100%', minHeight: 0 }}>
      <CodeMirror
        value={value}
        onChange={(next) => onChange(next)}
        theme={isDark ? 'dark' : 'light'}
        extensions={EXTENSIONS}
        height="100%"
        basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false }}
        style={{ height: '100%', fontSize: 'var(--font-size-editor)' }}
      />
    </div>
  );
}
