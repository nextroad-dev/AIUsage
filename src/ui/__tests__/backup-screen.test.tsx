import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert, Share } from 'react-native';

import BackupSettingsScreen from '@/app/settings/backup';
import type { BackupInspection } from '@/backup/archive';
import { BackupError } from '@/backup/crypto';

const BACKUP_CONTENT = '{"format":"aiusage-backup","version":1,"kdf":"PBKDF2-SHA256"}';

const mockCreateEncryptedBackup = jest.fn();
const mockInspectEncryptedBackup = jest.fn();
const mockRestoreBackupPayload = jest.fn();
const mockInvalidate = jest.fn(async () => undefined);
const mockLoadViews = jest.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
const mockSyncWidget = jest.fn(async (..._args: unknown[]): Promise<void> => undefined);
const mockReconcileSchedules = jest.fn(async (..._args: unknown[]) => ({ sent: 0 }));
const mockRepos = { marker: 'repos' };
const mockCredentials = { marker: 'credentials' };
const mockAccounts = { marker: 'accounts' };
const mockServices = {
  repos: mockRepos,
  credentials: mockCredentials,
  accounts: mockAccounts,
  cycleDeps: { marker: 'cycleDeps' },
};

jest.mock('@/backup/archive', () => ({
  createEncryptedBackup: (...args: unknown[]) => mockCreateEncryptedBackup(...args),
  inspectEncryptedBackup: (...args: unknown[]) => mockInspectEncryptedBackup(...args),
  restoreBackupPayload: (...args: unknown[]) => mockRestoreBackupPayload(...args),
}));
jest.mock('@/components/screen', () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
jest.mock('@/data/hooks', () => ({
  keys: { views: ['views'] },
  useServices: () => ({ data: mockServices }),
}));
jest.mock('@/data/load', () => ({
  loadViews: (...args: unknown[]) => mockLoadViews(...args),
}));
jest.mock('@/widgets/sync', () => ({
  syncWidget: (...args: unknown[]) => mockSyncWidget(...args),
}));
jest.mock('@/data/alert-schedules', () => ({
  reconcileAlertSchedules: (...args: unknown[]) => mockReconcileSchedules(...args),
}));

function inspectionFixture(): BackupInspection {
  return {
    payload: {
      schema: 'aiusage-backup-payload',
      version: 1,
      exportedAt: '2026-10-06T12:00:00.000Z',
      includesCredentials: true,
      accounts: [],
    },
    summary: {
      accounts: 2,
      withCredentials: 1,
      exportedAt: '2026-10-06T12:00:00.000Z',
      includesCredentials: true,
    },
  };
}

describe('BackupSettingsScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateEncryptedBackup.mockResolvedValue({
      content: BACKUP_CONTENT,
      summary: { accounts: 2, withCredentials: 1 },
    });
    mockInspectEncryptedBackup.mockResolvedValue(inspectionFixture());
    mockRestoreBackupPayload.mockResolvedValue({
      imported: 2,
      updated: 0,
      skipped: 0,
      needsSignIn: 1,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('validates export password length and confirmation before encrypting', async () => {
    await render(<BackupSettingsScreen />);
    expect(screen.getByLabelText('Include API keys and tokens').props.value).toBe(false);
    expect(screen.queryByText(/Without keys/)).toBeNull();
    expect(screen.queryByLabelText('Backup text')).toBeNull();

    await fireEvent.changeText(screen.getByLabelText('Password'), '12345');
    await fireEvent.changeText(screen.getByLabelText('Confirm password'), '12345');
    await fireEvent.press(screen.getByText('Create encrypted backup'));
    expect(screen.getByText('Use a password with at least 10 characters.')).toBeTruthy();
    expect(mockCreateEncryptedBackup).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByLabelText('Password'), 'secret1234');
    await fireEvent.changeText(screen.getByLabelText('Confirm password'), 'secret2345');
    await fireEvent.press(screen.getByText('Create encrypted backup'));
    expect(screen.getByText('Passwords do not match.')).toBeTruthy();
    expect(mockCreateEncryptedBackup).not.toHaveBeenCalled();
  });

  it('creates an encrypted backup, shows it read-only and shares it', async () => {
    const share = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: Share.sharedAction } as never);
    await render(<BackupSettingsScreen />);

    await fireEvent(screen.getByLabelText('Include API keys and tokens'), 'valueChange', true);
    expect(screen.queryByLabelText('Backup text')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Password'), 'secret1234');
    await fireEvent.changeText(screen.getByLabelText('Confirm password'), 'secret1234');
    await fireEvent.press(screen.getByText('Create encrypted backup'));

    await waitFor(() => expect(screen.getByText('Backup ready (2 accounts)')).toBeTruthy());
    expect(mockCreateEncryptedBackup).toHaveBeenCalledWith(
      { repos: mockRepos, credentials: mockCredentials },
      { password: 'secret1234', includeCredentials: true },
    );
    const preview = screen.getByLabelText('Encrypted backup');
    expect(preview.props.value).toBe(BACKUP_CONTENT);
    expect(preview.props.editable).toBe(false);

    await fireEvent.press(screen.getByText('Share'));
    await waitFor(() =>
      expect(share).toHaveBeenCalledWith({
        message: BACKUP_CONTENT,
        title: 'AIUsage-backup.aiusage',
      }),
    );
  });

  it('verifies a backup and restores it in merge mode, refreshing queries and widget', async () => {
    await render(<BackupSettingsScreen />);
    await fireEvent.press(screen.getByRole('radio', { name: 'Restore' }));
    expect(screen.queryByLabelText('Include API keys and tokens')).toBeNull();
    expect(screen.queryByText(/Restoring never sends/)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Backup text'), '  encrypted-json  ');
    await fireEvent.changeText(screen.getByLabelText('Backup password'), 'secret1234');
    await fireEvent.press(screen.getByText('Verify backup'));

    await waitFor(() => expect(screen.getByText('2 accounts (1 with credentials)')).toBeTruthy());
    expect(mockInspectEncryptedBackup).toHaveBeenCalledWith('encrypted-json', 'secret1234');

    await fireEvent.press(screen.getByText('Restore backup'));
    await waitFor(() => expect(screen.getByText('Restored 2 accounts')).toBeTruthy());
    expect(screen.getByText('1 accounts need sign-in or key update.')).toBeTruthy();
    expect(mockRestoreBackupPayload).toHaveBeenCalledWith(
      { repos: mockRepos, accounts: mockAccounts, credentials: mockCredentials },
      inspectionFixture().payload,
      'merge',
    );
    expect(mockReconcileSchedules).toHaveBeenCalledWith(mockServices.cycleDeps);
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['views'] });
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['alertSettings'] });
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['currencyDisplay'] });
    await waitFor(() => expect(mockLoadViews).toHaveBeenCalled());
    await waitFor(() => expect(mockSyncWidget).toHaveBeenCalledWith([], expect.any(Date)));
  });

  it('asks for confirmation before a replace restore and only then applies it', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockRestoreBackupPayload.mockResolvedValue({
      imported: 2,
      updated: 0,
      skipped: 0,
      needsSignIn: 0,
    });
    await render(<BackupSettingsScreen />);
    await fireEvent.press(screen.getByRole('radio', { name: 'Restore' }));
    await fireEvent.changeText(screen.getByLabelText('Backup text'), 'encrypted-json');
    await fireEvent.changeText(screen.getByLabelText('Backup password'), 'secret1234');
    await fireEvent.press(screen.getByText('Replace all'));
    await fireEvent.press(screen.getByText('Restore backup'));

    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(mockRestoreBackupPayload).not.toHaveBeenCalled();
    const [, message, buttons] = alert.mock.calls[0];
    expect(message).toContain('removes every account');
    expect(buttons?.[0].style).toBe('cancel');

    await act(async () => buttons?.[1].onPress?.());
    await waitFor(() =>
      expect(mockRestoreBackupPayload).toHaveBeenCalledWith(
        { repos: mockRepos, accounts: mockAccounts, credentials: mockCredentials },
        inspectionFixture().payload,
        'replace',
      ),
    );
  });

  it('reconciles actual local state after a partially failed restore', async () => {
    mockRestoreBackupPayload.mockRejectedValueOnce(new Error('partial restore'));
    await render(<BackupSettingsScreen />);
    await fireEvent.press(screen.getByRole('radio', { name: 'Restore' }));
    await fireEvent.changeText(screen.getByLabelText('Backup text'), 'encrypted-json');
    await fireEvent.changeText(screen.getByLabelText('Backup password'), 'secret1234');
    await fireEvent.press(screen.getByText('Restore backup'));
    await waitFor(() =>
      expect(mockReconcileSchedules).toHaveBeenCalledWith(mockServices.cycleDeps),
    );
    expect(screen.getByText('Could not restore the backup. Please try again.')).toBeTruthy();
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['views'] });
    expect(screen.queryByText('Restored 2 accounts')).toBeNull();
  });

  it('shows a clear message when the password is wrong', async () => {
    mockInspectEncryptedBackup.mockRejectedValue(
      new BackupError('wrong-password', 'Wrong password, or the backup was modified.'),
    );
    await render(<BackupSettingsScreen />);
    await fireEvent.press(screen.getByRole('radio', { name: 'Restore' }));
    await fireEvent.changeText(screen.getByLabelText('Backup text'), 'encrypted-json');
    await fireEvent.changeText(screen.getByLabelText('Backup password'), 'bad password');
    await fireEvent.press(screen.getByText('Verify backup'));

    await waitFor(() =>
      expect(screen.getByText('Wrong password, or the backup was modified.')).toBeTruthy(),
    );
    expect(mockRestoreBackupPayload).not.toHaveBeenCalled();
  });
});
