import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, errorMessage } from '@/api/client';
import type { AiField, AiFeature, AiPrepareResult, AiResult } from '@/api/types';
import { Dialog } from './Dialog';
import { t } from '@/i18n';

export interface AiSendPreviewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feature: AiFeature;
  itemId: string;
  initialFields: AiField[];
  onSent: (result: AiResult, feature: AiFeature) => void;
}

/**
 * Send preview (design 9.2 / UI-SEC-08). It renders the exact outbound messages
 * returned by `ai_preview_create` (never composed from local note text), the
 * backend `totalChars` and `warnings`.
 *
 * Private notes: the backend answers `AI_PRIVATE_CONSENT_REQUIRED`; the dialog
 * then shows the private-consent box and does NOT request a preview with
 * allowPrivate=true until the user ticks the consent checkbox.
 */
export function AiSendPreview({ open, onOpenChange, feature, itemId, initialFields, onSent }: AiSendPreviewProps) {
  const navigate = useNavigate();
  const [selectedFields, setSelectedFields] = useState<AiField[]>(initialFields);
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [privateFlow, setPrivateFlow] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [prepared, setPrepared] = useState<AiPrepareResult | null>(null);
  const [prepareError, setPrepareError] = useState<ApiError | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<ApiError | null>(null);
  const requestSeq = useRef(0);
  const sendSeq = useRef(0);

  const runPrepare = async (fields: AiField[], allow: boolean) => {
    if (fields.length === 0) {
      requestSeq.current += 1;
      setPrepared(null);
      setPrepareError(null);
      setPreparing(false);
      return;
    }
    const seq = ++requestSeq.current;
    setPreparing(true);
    setPrepareError(null);
    try {
      const result = await api.aiPrepare({ feature, itemId, fields, allowPrivate: allow });
      if (seq !== requestSeq.current) return;
      setPrepared(result);
    } catch (raw) {
      if (seq !== requestSeq.current) return;
      const error = ApiError.from(raw);
      setPrepared(null);
      setPrepareError(error);
      if (error.code === 'AI_PRIVATE_CONSENT_REQUIRED') setPrivateFlow(true);
    } finally {
      if (seq === requestSeq.current) setPreparing(false);
    }
  };

  useEffect(() => {
    if (!open) {
      requestSeq.current += 1;
      return;
    }
    setSelectedFields(initialFields);
    setAllowPrivate(false);
    setPrivateFlow(false);
    setPrepared(null);
    setPrepareError(null);
    setSendError(null);
    setSending(false);
    void runPrepare(initialFields, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, feature, itemId]);

  const toggleField = (field: AiField) => {
    if (sending) return;
    const next = selectedFields.includes(field)
      ? selectedFields.filter((item) => item !== field)
      : [...selectedFields, field];
    setSelectedFields(next);
    void runPrepare(next, allowPrivate);
  };

  const toggleConsent = (checked: boolean) => {
    if (sending) return;
    setAllowPrivate(checked);
    // Only after the user ticks consent do we request the real preview with allowPrivate=true.
    void runPrepare(selectedFields, checked);
  };

  const canSend = Boolean(
    prepared && !prepareError && !preparing && !sending && selectedFields.length > 0 && (!privateFlow || allowPrivate),
  );

  const send = async () => {
    if (!prepared || !canSend) return;
    const seq = ++sendSeq.current;
    setSending(true);
    setSendError(null);
    try {
      const result = await api.aiSend({ prepareId: prepared.prepareId });
      if (seq !== sendSeq.current) return;
      setSending(false);
      onSent(result.result, feature);
      onOpenChange(false);
    } catch (raw) {
      if (seq !== sendSeq.current) return;
      setSending(false);
      setSendError(ApiError.from(raw));
    }
  };

  const cancel = async () => {
    if (sending && prepared) {
      sendSeq.current += 1;
      try {
        await api.aiCancel({ prepareId: prepared.prepareId });
      } catch {
        // ignore cancel errors
      }
      setSending(false);
      setSendError(new ApiError({ code: 'AI_CANCELLED', message: 'cancelled', retryable: true }));
      return;
    }
    onOpenChange(false);
  };

  const blocked = prepareError?.code === 'AI_BLOCKED_SECRET';
  const notConfigured = prepareError?.code === 'AI_NOT_CONFIGURED';
  const offline = prepareError?.code === 'AI_OFFLINE';
  const consentRequired = prepareError?.code === 'AI_PRIVATE_CONSENT_REQUIRED';
  const otherPrepareError =
    prepareError && !blocked && !notConfigured && !offline && !consentRequired ? prepareError : null;

  const footer = blocked ? (
    <button type="button" className="btn" onClick={() => onOpenChange(false)}>
      {t('common.close')}
    </button>
  ) : notConfigured ? (
    <>
      <button type="button" className="btn" onClick={() => onOpenChange(false)}>
        {t('common.close')}
      </button>
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => {
          onOpenChange(false);
          navigate('/settings/ai');
        }}
      >
        {t('notes.aiGoSettings')}
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn" onClick={() => void cancel()} disabled={sending && !prepared}>
        {t('aiPreview.cancel')}
      </button>
      {!offline ? (
        <button
          type="button"
          className="btn btn-primary"
          disabled={!canSend}
          onClick={() => void send()}
        >
          {sending ? t('aiPreview.sending') : sendError ? t('aiPreview.tryAgain') : t('aiPreview.send')}
        </button>
      ) : (
        <button type="button" className="btn" onClick={() => onOpenChange(false)}>
          {t('common.close')}
        </button>
      )}
    </>
  );

  const fieldLabel = (field: AiField) => t(`aiPreview.field.${field}`);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (!next ? void cancel() : undefined)}
      title={t('aiPreview.title')}
      size="wide"
      footer={footer}
    >
      <div className="stack" style={{ marginTop: 4 }}>
        {blocked ? (
          <div className="banner banner-danger" role="alert">
            <div>
              <div className="strong">{t('aiPreview.blockedTitle')}</div>
              <div>{errorMessage(prepareError)}</div>
              <div className="small muted" style={{ marginTop: 4 }}>
                {t('aiPreview.blockedReason')}
              </div>
            </div>
          </div>
        ) : notConfigured ? (
          <div className="banner banner-warning">{t('aiPreview.notConfigured')}</div>
        ) : offline ? (
          <div className="banner banner-warning">{t('aiPreview.offline')}</div>
        ) : (
          <>
            <div className="small muted">
              {prepared
                ? t('aiPreview.provider', { provider: prepared.provider, model: prepared.model })
                : t('aiPreview.preparing')}
            </div>
            <div className="small strong">{t('aiPreview.feature', { feature: t(`aiFeature.${feature}`) })}</div>

            <div className="field-label">{t('aiPreview.fieldsToSend')}</div>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              {initialFields.map((field) => (
                <label key={field} className="checkbox-row" style={{ alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={selectedFields.includes(field)}
                    disabled={sending || preparing}
                    onChange={() => toggleField(field)}
                    aria-label={fieldLabel(field)}
                  />
                  <span>{fieldLabel(field)}</span>
                </label>
              ))}
              {prepared && prepared.fieldNames.length > 0 ? (
                <span className="small faint">
                  {t('aiPreview.fieldNames', {
                    fields: prepared.fieldNames
                      .map((name) => (name === 'title' || name === 'body' ? fieldLabel(name as AiField) : name))
                      .join('、'),
                  })}
                </span>
              ) : null}
            </div>
            {selectedFields.length === 0 ? <div className="small muted">{t('aiPreview.noFields')}</div> : null}

            {privateFlow ? (
              <div className="banner banner-danger" style={{ alignItems: 'flex-start' }}>
                <div className="stack" style={{ gap: 6 }}>
                  <div className="strong">{t('aiPreview.privateTitle')}</div>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={allowPrivate}
                      disabled={sending || preparing}
                      onChange={(e) => toggleConsent(e.target.checked)}
                    />
                    <span>{t('aiPreview.privateConsent')}</span>
                  </label>
                  {!allowPrivate ? (
                    <div className="small">{t('aiPreview.privateConsentRequired')}</div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {otherPrepareError ? (
              <div className="banner banner-danger" role="alert">
                <div style={{ flex: 1 }}>{t('aiPreview.prepareFailed', { message: errorMessage(otherPrepareError) })}</div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void runPrepare(selectedFields, allowPrivate)}
                >
                  {t('aiPreview.tryAgain')}
                </button>
              </div>
            ) : null}

            {preparing ? <div className="small muted">{t('aiPreview.preparing')}</div> : null}

            {prepared ? (
              <>
                <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                  <span className="field-label">{t('aiPreview.messagesTitle')}</span>
                  <span className="small muted">{t('aiPreview.totalChars', { count: prepared.totalChars })}</span>
                </div>
                <div
                  data-testid="ai-preview-messages"
                  style={{
                    maxHeight: 260,
                    overflow: 'auto',
                    padding: 10,
                    background: 'var(--surface-2)',
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-sm)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  {prepared.messages.map((message, index) => (
                    <div key={`${message.role}-${index}`}>
                      <div className="small strong" style={{ marginBottom: 2 }}>
                        {message.role === 'system' ? t('aiPreview.role.system') : t('aiPreview.role.user')}
                      </div>
                      <pre
                        className="mono"
                        style={{
                          margin: 0,
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          fontSize: 12,
                          lineHeight: 1.55,
                        }}
                      >
                        {message.content}
                      </pre>
                    </div>
                  ))}
                </div>

                <div>
                  <div className="field-label">{t('aiPreview.warningsTitle')}</div>
                  {prepared.warnings.length > 0 ? (
                    <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--warning)' }}>
                      {prepared.warnings.map((warning, index) => (
                        <li key={index}>{warning}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="small faint">{t('aiPreview.warningsEmpty')}</div>
                  )}
                </div>
              </>
            ) : null}

            {sendError ? (
              <div className="banner banner-danger" role="alert">
                {t('aiPreview.sendFailed', { message: errorMessage(sendError) })}
              </div>
            ) : null}
            <div className="small faint">{t('aiPreview.payloadLocked')}</div>
          </>
        )}
      </div>
    </Dialog>
  );
}
