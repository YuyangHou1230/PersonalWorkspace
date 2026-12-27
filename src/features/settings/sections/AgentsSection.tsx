import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '@/api/client';
import type { AgentCreateResult, AgentStatus, AgentTool } from '@/api/types';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Dialog } from '@/components/Dialog';
import { ErrorState } from '@/components/ErrorState';
import { useFolderTree } from '@/components/FolderPicker';
import { queryKeys } from '@/hooks/queryKeys';
import { t } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { copyPlainText } from '@/utils/clipboard';
import { formatDate, formatDateTime, formatRelativeTime } from '@/utils/format';

const ITEM_TOOLS: AgentTool[] = ['search_items', 'note_create', 'note_append', 'software_create'];
const DRAFT_TOOLS: AgentTool[] = ['credential_create_draft'];
const DEFAULT_TOOLS: AgentTool[] = ['note_create'];
const EXPIRY_CHOICES: Array<{ value: '7' | '30' | '90' | 'never'; days: 7 | 30 | 90 | null }> = [
  { value: '7', days: 7 },
  { value: '30', days: 30 },
  { value: '90', days: 90 },
  { value: 'never', days: null },
];

function statusBadge(status: AgentStatus): string {
  if (status === 'active') return 'badge badge-primary';
  if (status === 'expired') return 'badge badge-private';
  return 'badge badge-muted';
}

function statusLabel(status: AgentStatus): string {
  return t(`settings.agents.status.${status}`);
}

function resultLabel(resultClass: string): string {
  return t(`settings.agents.result.${resultClass}`);
}

interface FlatFolder {
  id: string;
  name: string;
  depth: number;
  isPrivate: boolean;
}

function useFlatNoteFolders(): FlatFolder[] {
  const foldersQuery = useFolderTree('note');
  const foldersData = foldersQuery.data;
  return useMemo(() => {
    const out: FlatFolder[] = [];
    const walk = (nodes: NonNullable<typeof foldersData>, depth: number) => {
      for (const node of (nodes ?? [])) {
        out.push({
          id: node.id,
          name: node.name,
          depth,
          isPrivate: node.effectiveSensitivity === 'private',
        });
        walk(node.children, depth + 1);
      }
    };
    if (foldersData) walk(foldersData, 0);
    return out;
  }, [foldersData]);
}

export function AgentsSection() {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const agentsQuery = useQuery({ queryKey: queryKeys.agents, queryFn: () => api.agentList() });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [savingPerms, setSavingPerms] = useState(false);
  const [editTools, setEditTools] = useState<AgentTool[]>([]);
  const [editFolders, setEditFolders] = useState<string[]>([]);
  const [editPrivateConfirmed, setEditPrivateConfirmed] = useState<string[]>([]);
  const folders = useFlatNoteFolders();
  const privateIds = useMemo(() => new Set(folders.filter((folder) => folder.isPrivate).map((folder) => folder.id)), [folders]);

  const agents = agentsQuery.data?.agents ?? [];
  const selected = agents.find((agent) => agent.id === selectedId) ?? null;

  const callsQuery = useQuery({
    queryKey: queryKeys.agentCalls(selectedId ?? 'none'),
    queryFn: () => api.agentCalls({ id: selectedId ?? '' }),
    enabled: Boolean(selectedId),
  });

  useEffect(() => {
    if (!selected) return;
    setEditTools([...selected.tools]);
    setEditFolders([...selected.folderIds]);
    setEditPrivateConfirmed(selected.folderIds.filter((id) => privateIds.has(id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  const effectiveFolders = (selectedFolders: string[], confirmed: string[]): string[] =>
    selectedFolders.filter((id) => !privateIds.has(id) || confirmed.includes(id));

  const savePermissions = async () => {
    if (!selected || savingPerms) return;
    setSavingPerms(true);
    try {
      await api.agentUpdate({
        id: selected.id,
        tools: editTools,
        folderIds: effectiveFolders(editFolders, editPrivateConfirmed),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.agents });
      await queryClient.invalidateQueries({ queryKey: queryKeys.agentCalls(selected.id) });
      addToast({ kind: 'success', message: t('settings.agents.detailPermissionsSaved') });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setSavingPerms(false);
    }
  };

  const revoke = async () => {
    if (!selected || revoking) return;
    setRevoking(true);
    try {
      await api.agentRevoke({ id: selected.id });
      await queryClient.invalidateQueries({ queryKey: queryKeys.agents });
      await queryClient.invalidateQueries({ queryKey: queryKeys.agentCalls(selected.id) });
      setRevokeOpen(false);
      addToast({ kind: 'success', message: t('settings.agents.detailRevokedToast') });
    } catch (raw) {
      addToast({ kind: 'error', message: errorMessage(raw), persistent: true });
    } finally {
      setRevoking(false);
    }
  };

  const folderName = (id: string) => folders.find((folder) => folder.id === id)?.name ?? id;

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 className="page-title">{t('settings.agents.title')}</h2>
        <button type="button" className="btn btn-primary" onClick={() => setWizardOpen(true)}>
          <Plus size={14} aria-hidden="true" />
          {t('settings.agents.add')}
        </button>
      </div>

      {agentsQuery.isLoading ? (
        <div className="stack">
          <div className="skeleton" style={{ height: 60 }} />
          <div className="skeleton" style={{ height: 60 }} />
        </div>
      ) : agentsQuery.error ? (
        <ErrorState error={agentsQuery.error} onRetry={() => void agentsQuery.refetch()} />
      ) : agents.length === 0 ? (
        <div className="panel stack" style={{ alignItems: 'center', textAlign: 'center', gap: 6, padding: 24 }}>
          <ShieldCheck size={26} aria-hidden="true" />
          <div className="strong">{t('settings.agents.empty')}</div>
          <div className="small muted">{t('settings.agents.emptyHint')}</div>
        </div>
      ) : (
        <div className="card" style={{ overflow: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>{t('settings.agents.colName')}</th>
                <th>{t('settings.agents.colStatus')}</th>
                <th>{t('settings.agents.colPermissions')}</th>
                <th>{t('settings.agents.colFolders')}</th>
                <th>{t('settings.agents.colExpires')}</th>
                <th>{t('settings.agents.colLastCall')}</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((agent) => (
                <tr
                  key={agent.id}
                  aria-selected={agent.id === selectedId}
                  tabIndex={0}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setSelectedId(agent.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedId(agent.id);
                    }
                  }}
                >
                  <td className="strong">{agent.name}</td>
                  <td>
                    <span className={statusBadge(agent.status)}>{statusLabel(agent.status)}</span>
                  </td>
                  <td className="small">
                    {agent.tools.length === 0
                      ? t('settings.agents.toolSummaryNone')
                      : agent.tools.map((tool) => t(`settings.agents.tool.${tool}`)).join(t('common.benefitSeparator'))}
                  </td>
                  <td className="small">
                    {agent.folderNames.length === 0
                      ? t('settings.agents.folderSummaryNone')
                      : agent.folderNames.join(t('common.benefitSeparator'))}
                  </td>
                  <td className="small">
                    {agent.expiresAt ? formatDate(agent.expiresAt) : t('settings.agents.never')}
                  </td>
                  <td className="small">{agent.lastCallAt ? formatRelativeTime(agent.lastCallAt) : t('settings.agents.noCalls')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected ? (
        <section className="panel stack" style={{ gap: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div className="row" style={{ gap: 8 }}>
              <span className="section-title" style={{ margin: 0 }}>
                {t('settings.agents.detailTitle', { name: selected.name })}
              </span>
              <span className={statusBadge(selected.status)}>{statusLabel(selected.status)}</span>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={selected.status === 'revoked'}
                onClick={() => setRevokeOpen(true)}
              >
                <Trash2 size={12} aria-hidden="true" />
                {t('settings.agents.detailRevoke')}
              </button>
            </div>
          </div>

          <div className="small muted">
            {selected.expiresAt ? `${t('settings.agents.colExpires')}: ${formatDateTime(selected.expiresAt)}` : t('settings.agents.expiryNever')}
            {selected.lastCallAt ? ` · ${t('settings.agents.colLastCall')}: ${formatDateTime(selected.lastCallAt)}` : ''}
          </div>

          <div className="stack" style={{ gap: 6 }}>
            <div className="field-label">{t('settings.agents.step2')}</div>
            {ITEM_TOOLS.map((tool) => (
              <label key={tool} className="checkbox-row">
                <input
                  type="checkbox"
                  disabled={selected.status === 'revoked'}
                  checked={editTools.includes(tool)}
                  onChange={(event) =>
                    setEditTools((prev) => (event.target.checked ? [...prev, tool] : prev.filter((item) => item !== tool)))
                  }
                />
                <span>{t(`settings.agents.tool.${tool}`)}</span>
              </label>
            ))}
            <div className="field-label" style={{ marginTop: 4 }}>
              {t('settings.agents.toolGroupDraft')}
            </div>
            {DRAFT_TOOLS.map((tool) => (
              <label key={tool} className="checkbox-row">
                <input
                  type="checkbox"
                  disabled={selected.status === 'revoked'}
                  checked={editTools.includes(tool)}
                  onChange={(event) =>
                    setEditTools((prev) => (event.target.checked ? [...prev, tool] : prev.filter((item) => item !== tool)))
                  }
                />
                <span>{t(`settings.agents.tool.${tool}`)}</span>
              </label>
            ))}
            <div className="small faint">{t('settings.agents.toolGroupDraftHint')}</div>
          </div>

          <div className="stack" style={{ gap: 6 }}>
            <div className="field-label">{t('settings.agents.folderRangeTitle')}</div>
            <div className="stack" style={{ gap: 4, maxHeight: 180, overflow: 'auto' }}>
              {folders.map((folder) => {
                const checked = editFolders.includes(folder.id);
                return (
                  <div key={folder.id} style={{ paddingLeft: folder.depth * 14 }}>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        disabled={selected.status === 'revoked'}
                        checked={checked}
                        onChange={(event) =>
                          setEditFolders((prev) =>
                            event.target.checked ? [...prev, folder.id] : prev.filter((item) => item !== folder.id),
                          )
                        }
                      />
                      <span>{folder.name}</span>
                      {folder.isPrivate ? <span className="badge badge-private">{t('settings.agents.folderPrivate')}</span> : null}
                    </label>
                    {folder.isPrivate && checked ? (
                      <label className="checkbox-row" style={{ marginLeft: 20, marginTop: 2 }}>
                        <input
                          type="checkbox"
                          disabled={selected.status === 'revoked'}
                          checked={editPrivateConfirmed.includes(folder.id)}
                          onChange={(event) =>
                            setEditPrivateConfirmed((prev) =>
                              event.target.checked ? [...prev, folder.id] : prev.filter((item) => item !== folder.id),
                            )
                          }
                        />
                        <span className="small">{t('settings.agents.folderPrivateConfirm', { name: folder.name })}</span>
                      </label>
                    ) : null}
                  </div>
                );
              })}
            </div>
            <div className="small faint">{t('settings.agents.folderRangeHint')}</div>
          </div>

          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {selected.folderIds.map((id) => (
              <span key={id} className="chip">
                {folderName(id)}
              </span>
            ))}
          </div>

          <div className="row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={selected.status === 'revoked' || savingPerms || editTools.length === 0}
              onClick={() => void savePermissions()}
            >
              {savingPerms ? t('common.saving') : t('settings.agents.detailSavePermissions')}
            </button>
          </div>

          <div>
            <div className="field-label" style={{ marginBottom: 4 }}>
              {t('settings.agents.callsTitle')}
            </div>
            <div className="small faint" style={{ marginBottom: 6 }}>
              {t('settings.agents.callsNoContent')}
            </div>
            {callsQuery.isLoading ? (
              <div className="skeleton" style={{ height: 60 }} />
            ) : callsQuery.error ? (
              <ErrorState error={callsQuery.error} onRetry={() => void callsQuery.refetch()} />
            ) : (callsQuery.data?.calls ?? []).length === 0 ? (
              <div className="small muted">{t('settings.agents.callsEmpty')}</div>
            ) : (
              <div style={{ maxHeight: 220, overflow: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t('settings.agents.callsColTime')}</th>
                      <th>{t('settings.agents.callsColTool')}</th>
                      <th>{t('settings.agents.callsColResult')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(callsQuery.data?.calls ?? []).map((call, index) => (
                      <tr key={`${call.at}-${index}`}>
                        <td className="small">{formatDateTime(call.at)}</td>
                        <td className="small">{t(`settings.agents.tool.${call.tool}`)}</td>
                        <td className="small">{resultLabel(call.resultClass)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      ) : (
        <div className="small muted">{t('settings.agents.selectAgent')}</div>
      )}

      <ConfirmDialog
        open={revokeOpen}
        onOpenChange={setRevokeOpen}
        title={t('settings.agents.detailRevokeTitle', { name: selected?.name ?? '' })}
        body={t('settings.agents.detailRevokeBody')}
        confirmLabel={t('settings.agents.detailRevokeConfirm', { name: selected?.name ?? '' })}
        onConfirm={() => void revoke()}
        danger
        busy={revoking}
      />

      <AgentWizard open={wizardOpen} onOpenChange={setWizardOpen} />
    </div>
  );
}

function AgentWizard({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const folders = useFlatNoteFolders();
  const privateIds = useMemo(() => new Set(folders.filter((folder) => folder.isPrivate).map((folder) => folder.id)), [folders]);

  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [tools, setTools] = useState<AgentTool[]>([...DEFAULT_TOOLS]);
  const [selectedFolders, setSelectedFolders] = useState<string[]>([]);
  const [privateConfirmed, setPrivateConfirmed] = useState<string[]>([]);
  const [expiryValue, setExpiryValue] = useState<'7' | '30' | '90' | 'never'>('30');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AgentCreateResult | null>(null);
  const [copied, setCopied] = useState(false);

  const reset = () => {
    setStep(1);
    setName('');
    setTools([...DEFAULT_TOOLS]);
    setSelectedFolders([]);
    setPrivateConfirmed([]);
    setExpiryValue('30');
    setCreating(false);
    setError(null);
    setResult(null);
    setCopied(false);
  };

  useEffect(() => {
    if (!open) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const effectiveFolders = selectedFolders.filter((id) => !privateIds.has(id) || privateConfirmed.includes(id));

  const toggleTool = (tool: AgentTool, checked: boolean) => {
    setTools((prev) => (checked ? [...prev, tool] : prev.filter((item) => item !== tool)));
  };

  const create = async () => {
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const days = EXPIRY_CHOICES.find((choice) => choice.value === expiryValue)?.days ?? 30;
      // Imperative call: the one-time token must not enter the query/mutation cache.
      const created = await api.agentCreate({
        name: name.trim(),
        tools,
        folderIds: effectiveFolders,
        expiresInDays: days,
      });
      setResult(created);
      setStep(5);
      await queryClient.invalidateQueries({ queryKey: queryKeys.agents });
    } catch (raw) {
      setError(t('settings.agents.createFailed', { message: errorMessage(raw) }));
    } finally {
      setCreating(false);
    }
  };

  const stepValid =
    step === 1
      ? name.trim().length > 0
      : step === 2
        ? tools.length > 0
        : step === 3
          ? effectiveFolders.length > 0
          : true;

  const footer =
    step < 5 ? (
      <>
        <button type="button" className="btn" onClick={() => onOpenChange(false)}>
          {t('common.cancel')}
        </button>
        {step > 1 ? (
          <button type="button" className="btn" onClick={() => setStep((value) => value - 1)} disabled={creating}>
            {t('settings.agents.wizardPrev')}
          </button>
        ) : null}
        {step < 4 ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!stepValid}
            onClick={() => setStep((value) => value + 1)}
          >
            {t('settings.agents.wizardNext')}
          </button>
        ) : (
          <button type="button" className="btn btn-primary" disabled={creating} onClick={() => void create()}>
            {creating ? t('settings.agents.wizardCreating') : t('settings.agents.wizardCreate')}
          </button>
        )}
      </>
    ) : (
      <button type="button" className="btn btn-primary" onClick={() => onOpenChange(false)}>
        {t('common.close')}
      </button>
    );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      title={t('settings.agents.wizardTitle')}
      size="wide"
      footer={footer}
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {[1, 2, 3, 4, 5].map((value) => (
            <span
              key={value}
              className={`badge ${value === step ? 'badge-primary' : 'badge-muted'}`}
              aria-current={value === step ? 'step' : undefined}
            >
              {value}. {t(`settings.agents.step${value}`)}
            </span>
          ))}
        </div>

        {step === 1 ? (
          <div className="field">
            <label className="field-label" htmlFor="agent-name">
              {t('settings.agents.nameLabel')}
            </label>
            <input
              id="agent-name"
              className="input"
              autoFocus
              value={name}
              placeholder={t('settings.agents.namePlaceholder')}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        ) : null}

        {step === 2 ? (
          <div className="stack" style={{ gap: 8 }}>
            <div className="field-label">{t('settings.agents.toolGroupItems')}</div>
            {ITEM_TOOLS.map((tool) => (
              <label key={tool} className="checkbox-row">
                <input type="checkbox" checked={tools.includes(tool)} onChange={(event) => toggleTool(tool, event.target.checked)} />
                <span>{t(`settings.agents.tool.${tool}`)}</span>
              </label>
            ))}
            <div className="field-label" style={{ marginTop: 6 }}>
              {t('settings.agents.toolGroupDraft')}
            </div>
            {DRAFT_TOOLS.map((tool) => (
              <label key={tool} className="checkbox-row">
                <input type="checkbox" checked={tools.includes(tool)} onChange={(event) => toggleTool(tool, event.target.checked)} />
                <span>{t(`settings.agents.tool.${tool}`)}</span>
              </label>
            ))}
            <div className="small faint">{t('settings.agents.toolGroupDraftHint')}</div>
            <div className="small faint">{t('settings.agents.defaultHint')}</div>
          </div>
        ) : null}

        {step === 3 ? (
          <div className="stack" style={{ gap: 6 }}>
            <div className="field-label">{t('settings.agents.folderRangeTitle')}</div>
            <div className="small muted">{t('settings.agents.folderRangeHint')}</div>
            <div className="stack" style={{ gap: 4, maxHeight: 260, overflow: 'auto' }}>
              {folders.map((folder) => {
                const checked = selectedFolders.includes(folder.id);
                return (
                  <div key={folder.id} style={{ paddingLeft: folder.depth * 16 }}>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(event) => {
                          if (event.target.checked) setSelectedFolders((prev) => [...prev, folder.id]);
                          else {
                            setSelectedFolders((prev) => prev.filter((item) => item !== folder.id));
                            setPrivateConfirmed((prev) => prev.filter((item) => item !== folder.id));
                          }
                        }}
                      />
                      <span>{folder.name}</span>
                      {folder.isPrivate ? <span className="badge badge-private">{t('settings.agents.folderPrivate')}</span> : null}
                    </label>
                    {folder.isPrivate && checked ? (
                      <label className="checkbox-row" style={{ marginLeft: 22, marginTop: 2 }}>
                        <input
                          type="checkbox"
                          checked={privateConfirmed.includes(folder.id)}
                          onChange={(event) =>
                            setPrivateConfirmed((prev) =>
                              event.target.checked ? [...prev, folder.id] : prev.filter((item) => item !== folder.id),
                            )
                          }
                        />
                        <span className="small">{t('settings.agents.folderPrivateConfirm', { name: folder.name })}</span>
                      </label>
                    ) : null}
                  </div>
                );
              })}
            </div>
            <div className="small faint">{t('settings.agents.folderPrivateHint')}</div>
          </div>
        ) : null}

        {step === 4 ? (
          <div className="stack" style={{ gap: 8 }}>
            <div className="field-label">{t('settings.agents.expiryTitle')}</div>
            {EXPIRY_CHOICES.map((choice) => (
              <label key={choice.value} className="checkbox-row">
                <input
                  type="radio"
                  name="agent-expiry"
                  checked={expiryValue === choice.value}
                  onChange={() => setExpiryValue(choice.value)}
                />
                <span>{t(`settings.agents.expiry.${choice.value}`)}</span>
              </label>
            ))}
          </div>
        ) : null}

        {step === 5 && result ? (
          <div className="stack" style={{ gap: 10 }}>
            <div className="banner banner-warning" role="alert">
              {t('settings.agents.tokenOnceWarning')}
            </div>
            <pre className="code-block" data-testid="agent-config-snippet">
              {result.configSnippet}
            </pre>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  const ok = await copyPlainText(result.configSnippet);
                  setCopied(true);
                  if (ok) addToast({ kind: 'success', message: t('settings.agents.configCopied') });
                }}
              >
                {t('settings.agents.copyConfig')}
              </button>
              {copied ? <span className="small muted">{t('settings.agents.configCopied')}</span> : null}
            </div>
            <div className="small faint">{t('settings.agents.tokenDiscardHint')}</div>
          </div>
        ) : null}

        {error ? (
          <div className="banner banner-danger" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
