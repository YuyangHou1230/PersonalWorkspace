import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { OnboardingPage } from './OnboardingPage';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    workspaceCreate: vi.fn(),
    settingsSet: vi.fn(),
    pickDir: vi.fn(),
  },
}));

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: mockApi };
});

function renderOnboarding() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/onboarding']}>
        <Routes>
          <Route path="/onboarding" element={<OnboardingPage />} />
          <Route path="/" element={<div>home-page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.workspaceCreate.mockResolvedValue({ ok: true });
  mockApi.settingsSet.mockResolvedValue({});
  mockApi.pickDir.mockResolvedValue({ path: 'D:\\Backups' });
});

describe('Onboarding wizard', () => {
  it('requires two matching passwords, the offline confirmation, and the loss warning; clears inputs after submit', async () => {
    renderOnboarding();
    expect(screen.getByText(t('onboarding.welcomeLine'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('onboarding.start') }));

    const passwordInput = screen.getByTestId('onboarding-password') as HTMLInputElement;
    const againInput = screen.getByTestId('onboarding-password-again') as HTMLInputElement;
    expect(passwordInput.type).toBe('password');
    expect(passwordInput.autocomplete).toBe('new-password');
    expect(againInput.type).toBe('password');
    expect(screen.getByText(t('onboarding.lossWarning'))).toBeInTheDocument();

    const nextButton = screen.getByRole('button', { name: t('onboarding.next') }) as HTMLButtonElement;
    expect(nextButton.disabled).toBe(true);

    // Too short
    fireEvent.change(passwordInput, { target: { value: 'short' } });
    fireEvent.change(againInput, { target: { value: 'short' } });
    expect(screen.getByText(t('onboarding.passwordTooShort'))).toBeInTheDocument();
    expect(nextButton.disabled).toBe(true);

    // Long, matching, strong enough
    const strong = 'correct-horse-battery-staple-2026';
    fireEvent.change(passwordInput, { target: { value: strong } });
    fireEvent.change(againInput, { target: { value: strong } });
    expect(nextButton.disabled).toBe(true); // still needs the offline confirmation checkbox
    fireEvent.click(screen.getByRole('checkbox', { name: t('onboarding.savedOfflineConfirm') }));
    expect(nextButton.disabled).toBe(false);

    fireEvent.click(nextButton);
    await waitFor(() => expect(mockApi.workspaceCreate).toHaveBeenCalledWith({ masterPassword: strong, backupDir: undefined }));
    await screen.findByText(t('onboarding.step3Title'));

    // Password inputs were cleared and are no longer mounted in step 3.
    expect(screen.queryByTestId('onboarding-password')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: t('onboarding.finish') }));
    await screen.findByText('home-page');
  });
});
