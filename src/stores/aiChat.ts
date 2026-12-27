import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AiChatActionProposal, AiToolTrace } from '@/api/types';

export interface AiChatActionEntry {
  id: string;
  proposal: AiChatActionProposal;
  status: 'pending' | 'done';
  createdId?: string;
  createdRoute?: string;
}

export interface AiChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  at: string;
  provider?: string;
  model?: string;
  attachedNoteTitle?: string;
  toolTraces?: AiToolTrace[];
  actions?: AiChatActionEntry[];
}

export interface AiChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  turns: AiChatTurn[];
}

interface AiChatState {
  sessions: AiChatSession[];
  activeSessionId: string | null;

  newSession(): string;
  selectSession(id: string): void;
  deleteSession(id: string): void;
  appendTurn(sessionId: string, turn: AiChatTurn): void;
  markActionDone(sessionId: string, turnId: string, actionId: string, createdId?: string, createdRoute?: string): void;
}

const MAX_SESSIONS = 30;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export const useAiChatStore = create<AiChatState>()(
  persist(
    (set, get) => ({
      sessions: [],
      activeSessionId: null,

      newSession: () => {
        const now = new Date().toISOString();
        const id = makeId('chat');
        const session: AiChatSession = {
          id,
          title: '',
          createdAt: now,
          updatedAt: now,
          turns: [],
        };
        set({
          sessions: [session, ...get().sessions].slice(0, MAX_SESSIONS),
          activeSessionId: id,
        });
        return id;
      },

      selectSession: (id) => set({ activeSessionId: id }),

      deleteSession: (id) => {
        const next = get().sessions.filter((s) => s.id !== id);
        const active = get().activeSessionId === id ? (next[0]?.id ?? null) : get().activeSessionId;
        set({ sessions: next, activeSessionId: active });
      },

      appendTurn: (sessionId, turn) => {
        const now = new Date().toISOString();
        const sessions = get().sessions.map((session) => {
          if (session.id !== sessionId) return session;
          const nextTitle =
            session.title || (turn.role === 'user' ? turn.content.trim().slice(0, 28) : session.title);
          return {
            ...session,
            title: nextTitle,
            updatedAt: now,
            turns: [...session.turns, turn],
          };
        });
        // Keep most recently updated session first.
        sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        set({ sessions });
      },

      markActionDone: (sessionId, turnId, actionId, createdId, createdRoute) => {
        set({
          sessions: get().sessions.map((session) => {
            if (session.id !== sessionId) return session;
            return {
              ...session,
              turns: session.turns.map((turn) => {
                if (turn.id !== turnId || !turn.actions) return turn;
                return {
                  ...turn,
                  actions: turn.actions.map((act) =>
                    act.id === actionId
                      ? { ...act, status: 'done' as const, createdId, createdRoute }
                      : act,
                  ),
                };
              }),
            };
          }),
        });
      },
    }),
    {
      name: 'pw-ai-chat',
    },
  ),
);
