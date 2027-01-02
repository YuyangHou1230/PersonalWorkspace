import { Check, Copy } from 'lucide-react';
import { isValidElement, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import { t } from '@/i18n';

export interface MarkdownPreviewProps {
  content: string;
  onExternalLink?: (url: string) => void;
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children);
  return '';
}

function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false);

  let language = '';
  let codeText = '';
  if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
    const match = String(children.props.className || '').match(/language-([\w#+.-]+)/i);
    if (match) language = match[1];
    codeText = extractText(children.props.children).replace(/\n$/, '');
  } else {
    codeText = extractText(children).replace(/\n$/, '');
  }

  const handleCopy = () => {
    if (!codeText) return;
    navigator.clipboard
      ?.writeText(codeText)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => undefined);
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span className="md-code-lang">{language || 'code'}</span>
        <button
          type="button"
          className="md-code-copy"
          aria-label={copied ? '已复制' : '复制代码'}
          onClick={handleCopy}
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

/**
 * Sanitized Markdown preview (UI-SEC-09). Links never navigate in-app: clicks ask
 * for confirmation and then go through `open_external`.
 */
export function MarkdownPreview({ content, onExternalLink }: MarkdownPreviewProps) {
  if (!content.trim()) {
    return <div className="small muted">{t('notes.previewEmpty')}</div>;
  }
  return (
    <div className="markdown-preview" aria-label={t('notes.previewAria')}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(event) => {
                event.preventDefault();
                if (href && onExternalLink) onExternalLink(href);
              }}
            >
              {children}
            </a>
          ),
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          table: ({ children }) => (
            <div className="md-table-wrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
