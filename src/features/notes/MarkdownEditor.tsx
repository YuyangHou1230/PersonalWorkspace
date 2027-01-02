import { useEffect, useMemo, useRef, useState } from 'react';
import CodeMirror, { EditorView } from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';

export interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  /** Optional handler invoked when the user pastes an image from the clipboard. */
  onPasteImage?: (file: File) => Promise<string | null>;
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

export function MarkdownEditor({ value, onChange, ariaLabel, onPasteImage }: MarkdownEditorProps) {
  const [isDark, setIsDark] = useState(detectDarkTheme);
  const pasteHandlerRef = useRef(onPasteImage);
  pasteHandlerRef.current = onPasteImage;

  const extensions = useMemo(
    () => [
      markdown(),
      EditorView.lineWrapping,
      EditorView.domEventHandlers({
        paste(event, view) {
          const handler = pasteHandlerRef.current;
          if (!handler) return false;
          const items = Array.from(event.clipboardData?.items ?? []);
          const imageItem = items.find((item) => item.kind === 'file' && item.type.startsWith('image/'));
          if (!imageItem) return false;
          const file = imageItem.getAsFile();
          if (!file) return false;

          event.preventDefault();
          const placeholder = `![正在上传图片…](uploading-${Date.now()})`;
          const { from, to } = view.state.selection.main;
          view.dispatch({
            changes: { from, to, insert: placeholder },
            selection: { anchor: from + placeholder.length },
          });

          void handler(file)
            .then((markdownSnippet) => {
              const docStr = view.state.doc.toString();
              const idx = docStr.indexOf(placeholder);
              if (idx < 0) return;
              const replacement = markdownSnippet ?? '';
              view.dispatch({
                changes: { from: idx, to: idx + placeholder.length, insert: replacement },
                selection: { anchor: idx + replacement.length },
              });
            })
            .catch(() => {
              const docStr = view.state.doc.toString();
              const idx = docStr.indexOf(placeholder);
              if (idx >= 0) {
                view.dispatch({ changes: { from: idx, to: idx + placeholder.length, insert: '' } });
              }
            });
          return true;
        },
      }),
    ],
    [],
  );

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
        extensions={extensions}
        height="100%"
        basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false }}
        style={{ height: '100%', fontSize: 'var(--font-size-editor)' }}
      />
    </div>
  );
}
