import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Tooltip from '@radix-ui/react-tooltip';
import { RouterProvider } from 'react-router-dom';
import { CopyNoticeDialog } from '@/components/CopyNoticeDialog';
import { AppErrorBoundary } from '@/components/AppErrorBoundary';
import { ToastRegion } from '@/components/Toast';
import { GlobalUnlockDialog } from '@/features/unlock/UnlockDialog';
import { useAppBootstrap } from '@/hooks/useAppBootstrap';
import { router } from './router';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 5000,
    },
  },
});

export default function App() {
  useAppBootstrap();
  return (
    <QueryClientProvider client={queryClient}>
      <Tooltip.Provider delayDuration={300}>
        <AppErrorBoundary>
          <RouterProvider router={router} />
        </AppErrorBoundary>
        <ToastRegion />
        <CopyNoticeDialog />
        <GlobalUnlockDialog />
      </Tooltip.Provider>
    </QueryClientProvider>
  );
}
