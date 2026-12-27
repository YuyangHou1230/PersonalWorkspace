import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';

export interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
}

export function MarkdownEditor({ value, onChange, ariaLabel }: MarkdownEditorProps) {
  return (
    <div role="group" aria-label={ariaLabel} data-testid="markdown-editor" style={{ height: '100%', minHeight: 0 }}>
      <CodeMirror
        value={value}
        onChange={(next) => onChange(next)}
        extensions={[markdown()]}
        height="100%"
        basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false }}
        style={{ height: '100%', fontSize: 'var(--font-size-editor)' }}
      />
    </div>
  );
}
