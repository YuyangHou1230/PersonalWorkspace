import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AiFeature, AiResult, SensitivityLevel } from '@/api/types';
import type { AiApplyPayload } from '@/features/ai/AiResultDrawer';

export type ToastKind = 'success' | 'error' | 'info';
export type GlobalSaveStatus = 'idle' | 'saving' | 'saved' | 'error';
export type NoteViewMode = 'preview' | 'split' | 'edit';

export interface AiNoteContext {
  noteId: string;
  title: string;
  bodyMd: string;
  sensitivity: SensitivityLevel;
  result: AiResult | null;
  applying: boolean;
  onRunFeature: (feature: AiFeature) => void;
  onApply: (payload: AiApplyPayload) => void | Promise<void>;
  onClearResult: () => void;
}

export interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Errors stay until dismissed. */
  persistent?: boolean;
}

export interface AgentActivityBanner {
  agentName: string;
  tool: string;
  itemId?: string | null;
  at: number;
}

interface UiState {
  // Persisted UI preferences (never secrets).
  sidebarCollapsed: boolean;
  listPaneWidth: number;
  notesListCollapsed: boolean;
  noteViewMode: NoteViewMode;

  // In-memory UI state only.
  toasts: ToastItem[];
  globalSaveStatus: GlobalSaveStatus;
  unlockedDialogHandled: boolean;
  unlockDialogOpen: boolean;
  unlockDialogMessage: string | null;
  online: boolean;
  agentActivity: AgentActivityBanner | null;
  capturePrefill: string | null;
  copyNoticeOpen: boolean;
  aiSidebarOpen: boolean;
  aiNoteContext: AiNoteContext | null;

  setSidebarCollapsed(collapsed: boolean): void;
  toggleSidebar(): void;
  setListPaneWidth(width: number): void;
  setNotesListCollapsed(collapsed: boolean): void;
  toggleNotesList(): void;
  setNoteViewMode(mode: NoteViewMode): void;

  addToast(toast: Omit<ToastItem, 'id'>): string;
  dismissToast(id: string): void;
  setGlobalSaveStatus(status: GlobalSaveStatus): void;
  openUnlockDialog(message?: string | null): void;
  closeUnlockDialog(): void;
  setOnline(online: boolean): void;
  setAgentActivity(banner: AgentActivityBanner | null): void;
  setCapturePrefill(text: string | null): void;
  openCopyNotice(): void;
  closeCopyNotice(): void;
  setAiSidebarOpen(open: boolean): void;
  toggleAiSidebar(): void;
  setAiNoteContext(ctx: AiNoteContext | null): void;
}

let toastSeq = 0;

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      sidebarCollapsed: false,
      listPaneWidth: 300,
      notesListCollapsed: false,
      noteViewMode: 'preview',

      toasts: [],
      globalSaveStatus: 'idle',
      unlockedDialogHandled: false,
      unlockDialogOpen: false,
      unlockDialogMessage: null,
      online: true,
      agentActivity: null,
      capturePrefill: null,
      copyNoticeOpen: false,
      aiSidebarOpen: false,
      aiNoteContext: null,

      setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      setListPaneWidth: (width) => set({ listPaneWidth: Math.min(460, Math.max(250, width)) }),
      setNotesListCollapsed: (collapsed) => set({ notesListCollapsed: collapsed }),
      toggleNotesList: () => set({ notesListCollapsed: !get().notesListCollapsed }),
      setNoteViewMode: (noteViewMode) => set({ noteViewMode }),

      addToast: (toast) => {
        toastSeq += 1;
        const id = `toast-${Date.now()}-${toastSeq}`;
        set({ toasts: [...get().toasts, { ...toast, id }] });
        return id;
      },
      dismissToast: (id) => set({ toasts: get().toasts.filter((item) => item.id !== id) }),
      setGlobalSaveStatus: (status) => set({ globalSaveStatus: status }),
      openUnlockDialog: (message = null) => set({ unlockDialogOpen: true, unlockDialogMessage: message }),
      closeUnlockDialog: () => set({ unlockDialogOpen: false, unlockDialogMessage: null }),
      setOnline: (online) => set({ online }),
      setAgentActivity: (banner) => set({ agentActivity: banner }),
      setCapturePrefill: (text) => set({ capturePrefill: text }),
      openCopyNotice: () => set({ copyNoticeOpen: true }),
      closeCopyNotice: () => set({ copyNoticeOpen: false }),
      setAiSidebarOpen: (open) => set({ aiSidebarOpen: open }),
      toggleAiSidebar: () => set({ aiSidebarOpen: !get().aiSidebarOpen }),
      setAiNoteContext: (ctx) => set({ aiNoteContext: ctx }),
    }),
    {
      name: 'pw-ui',
      partialize: (state) => ({
        sidebarCollapsed: state.sidebarCollapsed,
        listPaneWidth: state.listPaneWidth,
        notesListCollapsed: state.notesListCollapsed,
        noteViewMode: state.noteViewMode,
      }),
    },
  ),
);
