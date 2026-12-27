import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';

export const SETTINGS_QUERY_KEY = ['settings'] as const;

export function useAppSettings() {
  return useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => api.settingsGet(),
    staleTime: 15_000,
  });
}
