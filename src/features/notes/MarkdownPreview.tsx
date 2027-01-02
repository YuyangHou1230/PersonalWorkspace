import { Check, Copy } from 'lucide-react';
import { isValidElement, useEffect, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import { getServerToken, getServerUrl } from '@/api/client';
import { t } from '@/i18n';

export interface MarkdownPreviewProps {
  content: string;
  onExternalLink?: (url: string) => void;
  /** Enables interactive task list checkboxes in preview mode. */
  onToggleTask?: (taskIndex: number) => void;
  /** Assigns deterministic `md-heading-N` IDs to H1-H3 for TOC anchor jumps. */
  showHeadingIds?: boolean;
  /** Compact typography variant for narrow surfaces like the AI sidebar. */
  compact?: boolean;
}

function AuthImage({ src, alt }: { src?: string; alt?: string }) {
  const isProtectedAttachment = Boolean(src && src.startsWith('/api/attachments/'));
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() => (isProtectedAttachment ? null : src || null));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isProtectedAttachment || !src) {
      setResolvedSrc(src || null);
      setFailed(false);
      return;
    }
    let active = true;
    let objectUrl: string | null = null;
    const baseUrl = getServerUrl();
    const token = getServerToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;

    fetch(`${baseUrl}${src}`, { method: 'GET', headers })
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.blob();
      })
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setResolvedSrc(objectUrl);
        setFailed(false);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [isProtectedAttachment, src]);

  if (failed) {
    return <span className="small muted">[图片加载失败：{alt || src}]</span>;
  }
  if (!resolvedSrc) {
    return <span className="small muted">[正在加载图片…]</span>;
  }
  return <img src={resolvedSrc} alt={alt || ''} loading="lazy" />;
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
export function MarkdownPreview({
  content,
  onExternalLink,
  onToggleTask,
  showHeadingIds = false,
  compact = false,
}: MarkdownPreviewProps) {
  if (!content.trim()) {
    return <div className="small muted">{t('notes.previewEmpty')}</div>;
  }
  let headingIdx = 0;
  let taskIdx = 0;
  return (
    <div
      className={`markdown-preview${compact ? ' markdown-preview-compact' : ''}`}
      aria-label={t('notes.previewAria')}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          h1: ({ children }) => <h1 id={showHeadingIds ? `md-heading-${headingIdx++}` : undefined}>{children}</h1>,
          h2: ({ children }) => <h2 id={showHeadingIds ? `md-heading-${headingIdx++}` : undefined}>{children}</h2>,
          h3: ({ children }) => <h3 id={showHeadingIds ? `md-heading-${headingIdx++}` : undefined}>{children}</h3>,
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
          img: ({ src, alt }) => <AuthImage src={src} alt={alt} />,
          input: ({ type, checked }) => {
            if (type !== 'checkbox') {
              return <input type={type} disabled readOnly />;
            }
            if (!onToggleTask) {
              return <input type="checkbox" checked={Boolean(checked)} disabled readOnly />;
            }
            const currentIdx = taskIdx++;
            return (
              <input
                type="checkbox"
                className="md-task-checkbox-interactive"
                checked={Boolean(checked)}
                onChange={() => onToggleTask(currentIdx)}
              />
            );
          },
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
