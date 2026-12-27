import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { AppSettings, SettingsPatch } from '@/api/types';
import { useAppSettings, SETTINGS_QUERY_KEY } from '@/hooks/useAppSettings';
import { setLanguage } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { applyTheme } from '@/utils/theme';

export function useSettingsData() {
  const query = useAppSettings();
  const queryClient = useQueryClient();
  const addToast = useUiStore((state) => state.addToast);
  const mutation = useMutation({
    mutationFn: async (patch: SettingsPatch): Promise<AppSettings> => api.settingsSet({ patch }),
    onSuccess: (data) => {
      queryClient.setQueryData(SETTINGS_QUERY_KEY, data);
      applyTheme(data.theme);
      setLanguage(data.language);
    },
  });

  const update = async (patch: SettingsPatch): Promise<AppSettings> => mutation.mutateAsync(patch);

  return {
    settings: query.data,
    isLoading: query.isLoading,
    error: query.error,
    refetch: () => void query.refetch(),
    update,
    saving: mutation.isPending,
    addToast,
  };
}
