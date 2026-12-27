import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import { t } from '@/i18n';

export interface MarkdownPreviewProps {
  content: string;
  onExternalLink?: (url: string) => void;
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
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
