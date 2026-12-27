import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '@/i18n';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

/**
 * Top-level error boundary (UI-SEC-03). It renders a generic fallback and
 * intentionally never logs props or error payloads to the console.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Intentionally no console output: error payloads may contain user content.
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          style={{ height: '100vh', overflow: 'auto', display: 'flex', padding: 24, background: 'var(--bg)' }}
        >
          <div className="card" style={{ padding: 24, maxWidth: 420, margin: 'auto' }}>
            <div className="page-title">{t('errorBoundary.title')}</div>
            <div className="small muted" style={{ marginTop: 8 }}>
              {t('errorBoundary.body')}
            </div>
            <button
              type="button"
              className="btn btn-primary"
              style={{ marginTop: 16 }}
              onClick={() => window.location.reload()}
            >
              {t('errorBoundary.reload')}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
