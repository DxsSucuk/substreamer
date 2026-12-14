jest.mock('../../../store/persistence/kvStorage', () =>
  require('../../../store/persistence/__mocks__/kvStorage'),
);

jest.mock('../../../hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      primary: '#ff6600',
      textPrimary: '#ffffff',
      textSecondary: '#888888',
      border: '#333333',
      card: '#1e1e1e',
    },
  }),
}));

const mockAlert = jest.fn();
jest.mock('../../../hooks/useThemedAlert', () => ({
  useThemedAlert: () => ({ alert: mockAlert, confirm: jest.fn() }),
}));

jest.mock('../RestoreBackupSheet', () => ({
  RestoreBackupSheet: ({ visible }: { visible: boolean }) => {
    const { Text } = require('react-native');
    const React = require('react');
    return visible ? React.createElement(Text, null, 'restore-sheet-open') : null;
  },
}));

const mockShareAsync = jest.fn();
jest.mock('expo-sharing', () => ({
  shareAsync: (...args: unknown[]) => mockShareAsync(...args),
}));

const mockCreateBackup = jest.fn();
const mockPruneBackups = jest.fn();
const mockExportBackupFile = jest.fn();
const mockImportBackupFile = jest.fn();
jest.mock('../../../services/backupService', () => ({
  createBackup: (...args: unknown[]) => mockCreateBackup(...args),
  pruneBackups: (...args: unknown[]) => mockPruneBackups(...args),
  exportBackupFile: (...args: unknown[]) => mockExportBackupFile(...args),
  importBackupFile: (...args: unknown[]) => mockImportBackupFile(...args),
  makeBackupIdentityKey: (url: string, user: string) => `${url}|${user}`,
}));

import React from 'react';
import { Switch } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import i18n from '../../../i18n/i18n';
import { authStore } from '../../../store/authStore';
import { backupStore } from '../../../store/backupStore';
import { settingsStyles } from '../../../styles/settingsStyles';
import { BackupRestoreCard } from '../BackupRestoreCard';

const ENTRY = { stem: 'backup-a', username: 'alice', serverUrl: 'https://music.example.com' };

beforeEach(() => {
  jest.clearAllMocks();
  authStore.setState({ serverUrl: 'https://music.example.com', primaryServerUrl: null, username: 'user' });
  backupStore.setState({ autoBackupEnabled: false, lastBackupTimes: {} });
  mockCreateBackup.mockResolvedValue('backup-new');
  mockPruneBackups.mockResolvedValue(undefined);
  mockExportBackupFile.mockResolvedValue('file:///cache/backup-export/substreamer-backup-new.json.gz');
  mockShareAsync.mockResolvedValue(undefined);
});

describe('BackupRestoreCard export', () => {
  it('writes a fresh backup and shares it as a gzip file', async () => {
    render(<BackupRestoreCard />);

    fireEvent.press(screen.getByText(i18n.t('exportBackup')));

    await waitFor(() => expect(mockShareAsync).toHaveBeenCalledWith(
      'file:///cache/backup-export/substreamer-backup-new.json.gz',
      { mimeType: 'application/gzip', dialogTitle: i18n.t('exportBackup') },
    ));
    expect(mockCreateBackup).toHaveBeenCalledWith();
    expect(mockPruneBackups).toHaveBeenCalled();
    expect(mockExportBackupFile).toHaveBeenCalledWith('backup-new');
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it.each([
    ['creating the backup', () => mockCreateBackup.mockRejectedValue(new Error('no session'))],
    ['writing the file', () => mockExportBackupFile.mockRejectedValue(new Error('disk full'))],
    ['sharing', () => mockShareAsync.mockRejectedValue(new Error('no activity'))],
    ['getting no backup back', () => mockCreateBackup.mockResolvedValue(null)],
  ])('reports a failure while %s', async (_label, arrange) => {
    arrange();
    render(<BackupRestoreCard />);

    fireEvent.press(screen.getByText(i18n.t('exportBackup')));

    await waitFor(() => expect(mockAlert).toHaveBeenCalledWith(
      i18n.t('backupExportFailed'), i18n.t('backupExportFailedMessage'),
    ));
  });
});

describe('BackupRestoreCard import', () => {
  async function importWith(result: unknown) {
    mockImportBackupFile.mockResolvedValue(result);
    render(<BackupRestoreCard />);
    fireEvent.press(screen.getByText(i18n.t('importBackup')));
    await waitFor(() => expect(mockImportBackupFile).toHaveBeenCalled());
    // Let the handler finish and re-enable the button.
    await screen.findByText(i18n.t('importBackup'));
  }

  it.each(['current', 'other'])('points to Restore for a %s backup', async (visibility) => {
    await importWith({ status: 'imported', entry: ENTRY, visibility, alreadyPresent: false });

    expect(mockAlert).toHaveBeenCalledWith(i18n.t('backupImported'), i18n.t('backupImportedMessage'));
  });

  it('says when the backup was already imported', async () => {
    await importWith({ status: 'imported', entry: ENTRY, visibility: 'current', alreadyPresent: true });

    expect(mockAlert).toHaveBeenCalledWith(i18n.t('backupAlreadyImported'), i18n.t('backupImportedMessage'));
  });

  it('names the account a hidden backup belongs to', async () => {
    await importWith({ status: 'imported', entry: ENTRY, visibility: 'hidden', alreadyPresent: false });

    expect(mockAlert).toHaveBeenCalledWith(
      i18n.t('backupImported'),
      i18n.t('backupImportedOtherAccount', { username: 'alice' }),
    );
    expect(i18n.t('backupImportedOtherAccount', { username: 'alice' })).toContain('alice');
  });

  it.each([
    ['invalid', 'backupImportInvalid'],
    ['newer', 'backupImportNewer'],
    ['tooLarge', 'backupImportTooLarge'],
  ])('explains a %s file', async (status, key) => {
    await importWith({ status });

    expect(mockAlert).toHaveBeenCalledWith(i18n.t('backupImportFailed'), i18n.t(key));
  });

  it('stays quiet when the pick is canceled', async () => {
    await importWith({ status: 'canceled' });

    expect(mockAlert).not.toHaveBeenCalled();
  });

  it('reports an import that throws', async () => {
    mockImportBackupFile.mockRejectedValue(new Error('disk full'));
    render(<BackupRestoreCard />);

    fireEvent.press(screen.getByText(i18n.t('importBackup')));

    await waitFor(() => expect(mockAlert).toHaveBeenCalledWith(
      i18n.t('backupImportFailed'), i18n.t('backupImportFailedMessage'),
    ));
  });
});

describe('BackupRestoreCard', () => {
  it('backs up now and prunes', async () => {
    render(<BackupRestoreCard />);

    fireEvent.press(screen.getByText(i18n.t('backUp')));

    await waitFor(() => expect(mockPruneBackups).toHaveBeenCalled());
    expect(mockCreateBackup).toHaveBeenCalled();
    expect(mockExportBackupFile).not.toHaveBeenCalled();
  });

  it('reports a failed backup', async () => {
    mockCreateBackup.mockRejectedValue(new Error('no session'));
    render(<BackupRestoreCard />);

    fireEvent.press(screen.getByText(i18n.t('backUp')));

    await waitFor(() => expect(mockAlert).toHaveBeenCalledWith(
      i18n.t('backupFailed'), i18n.t('backupFailedMessage'),
    ));
  });

  it('toggles auto backup', () => {
    render(<BackupRestoreCard />);

    fireEvent(screen.UNSAFE_getByType(Switch), 'valueChange', true);

    expect(backupStore.getState().autoBackupEnabled).toBe(true);
  });

  it('shows the last backup time for this identity, or never', () => {
    const { unmount } = render(<BackupRestoreCard />);
    expect(screen.getByText(i18n.t('never'))).toBeTruthy();
    unmount();

    backupStore.setState({ lastBackupTimes: { 'https://music.example.com|user': Date.UTC(2026, 0, 2) } });
    render(<BackupRestoreCard />);
    expect(screen.queryByText(i18n.t('never'))).toBeNull();
  });

  it('opens the restore sheet', () => {
    render(<BackupRestoreCard />);

    fireEvent.press(screen.getByText(i18n.t('restore')));

    expect(screen.getByText('restore-sheet-open')).toBeTruthy();
  });

  it('mentions settings in the backup description', () => {
    render(<BackupRestoreCard />);

    expect(screen.getByText(/settings/)).toBeTruthy();
  });

  it('shows never without a session', () => {
    authStore.setState({ serverUrl: null, primaryServerUrl: null, username: null });

    render(<BackupRestoreCard />);

    expect(screen.getByText(i18n.t('never'))).toBeTruthy();
  });

  it('dims every button while pressed', () => {
    render(<BackupRestoreCard />);

    const pressables = screen.UNSAFE_root.findAll((node) => typeof node.props.onPress === 'function'
      && typeof node.props.style === 'function');
    expect(pressables).toHaveLength(4);
    for (const pressable of pressables) {
      expect(pressable.props.style({ pressed: true })).toContain(settingsStyles.pressed);
    }
  });
});
