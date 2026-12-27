import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ToastKind = 'success' | 'error' | 'info';
export type GlobalSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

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

  setSidebarCollapsed(collapsed: boolean): void;
  toggleSidebar(): void;
  setListPaneWidth(width: number): void;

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
}

let toastSeq = 0;

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      sidebarCollapsed: false,
      listPaneWidth: 320,

      toasts: [],
      globalSaveStatus: 'idle',
      unlockedDialogHandled: false,
      unlockDialogOpen: false,
      unlockDialogMessage: null,
      online: true,
      agentActivity: null,
      capturePrefill: null,
      copyNoticeOpen: false,

      setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      setListPaneWidth: (width) => set({ listPaneWidth: Math.min(480, Math.max(260, width)) }),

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
    }),
    {
      name: 'pw-ui',
      partialize: (state) => ({
        sidebarCollapsed: state.sidebarCollapsed,
        listPaneWidth: state.listPaneWidth,
      }),
    },
  ),
);
