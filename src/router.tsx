import { createHashRouter, Navigate } from 'react-router-dom';
import { AppShell } from '@/components/AppShell';
import { CapturePage } from '@/features/capture/CapturePage';
import { ConnectServerPage } from '@/features/connect/ConnectServerPage';
import { HomePage } from '@/features/home/HomePage';
import { NotesPage } from '@/features/notes/NotesPage';
import { OnboardingPage } from '@/features/onboarding/OnboardingPage';
import { SearchPage } from '@/features/search/SearchPage';
import { SettingsPage } from '@/features/settings/SettingsPage';
import { SoftwareEditorPage } from '@/features/software/SoftwareEditorPage';
import { SoftwareListPage } from '@/features/software/SoftwareListPage';
import { TasksPage } from '@/features/tasks/TasksPage';
import { TrashPage } from '@/features/trash/TrashPage';
import { UnlockPage } from '@/features/unlock/UnlockPage';
import { VaultPage } from '@/features/vault/VaultPage';

export const router = createHashRouter([
  { path: '/connect-server', element: <ConnectServerPage /> },
  { path: '/onboarding', element: <OnboardingPage /> },
  { path: '/unlock', element: <UnlockPage /> },
  { path: '/capture', element: <CapturePage /> },
  {
    path: '/',
    element: <AppShell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'notes', element: <NotesPage /> },
      { path: 'notes/:id', element: <NotesPage /> },
      { path: 'tasks', element: <TasksPage /> },
      { path: 'software', element: <SoftwareListPage /> },
      { path: 'software/new', element: <SoftwareEditorPage /> },
      { path: 'software/:id', element: <SoftwareEditorPage /> },
      { path: 'vault', element: <VaultPage /> },
      { path: 'vault/new', element: <VaultPage /> },
      { path: 'vault/drafts/:id', element: <VaultPage /> },
      { path: 'vault/:id', element: <VaultPage /> },
      { path: 'search', element: <SearchPage /> },
      { path: 'trash', element: <TrashPage /> },
      { path: 'settings', element: <Navigate to="/settings/general" replace /> },
      { path: 'settings/:section', element: <SettingsPage /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);
