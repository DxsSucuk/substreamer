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
      label: '#aaaaaa',
      green: '#00ff00',
      red: '#ff0000',
    },
  }),
}));

const mockAlert = jest.fn();
const mockConfirm = jest.fn();
jest.mock('../../../hooks/useThemedAlert', () => ({
  useThemedAlert: () => ({ alert: mockAlert, confirm: mockConfirm }),
}));

jest.mock('../../BottomSheet', () => ({
  BottomSheet: ({ visible, onClose, children }: {
    visible: boolean; onClose: () => void; children: React.ReactNode;
  }) => {
    const { Pressable, Text } = require('react-native');
    const React = require('react');
    return visible
      ? React.createElement(React.Fragment, null,
          React.createElement(Pressable, { onPress: onClose }, React.createElement(Text, null, 'close-sheet')),
          children)
      : null;
  },
}));

jest.mock('../../../utils/stringHelpers', () => ({
  ...jest.requireActual('../../../utils/stringHelpers'),
  minDelay: () => Promise.resolve(),
}));

const mockListBackups = jest.fn();
const mockRestoreBackup = jest.fn();
jest.mock('../../../services/backupService', () => ({
  listBackups: (...args: unknown[]) => mockListBackups(...args),
  restoreBackup: (...args: unknown[]) => mockRestoreBackup(...args),
}));

import React from 'react';
import { ActivityIndicator, Switch } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import i18n from '../../../i18n/i18n';
import { authStore } from '../../../store/authStore';
import { deviceIdentityStore } from '../../../store/deviceIdentityStore';
import { settingsStyles } from '../../../styles/settingsStyles';
import { formatBytes } from '../../../utils/formatters';
import { RestoreBackupSheet } from '../RestoreBackupSheet';

import type { BackupEntry } from '../../../services/backupService';

const LOCAL_DEVICE = 'local-device';

function entry(overrides: Partial<BackupEntry> = {}): BackupEntry {
  return {
    createdAt: '2026-01-02T03:04:05.000Z',
    scrobbleCount: 2,
    scrobbleSizeBytes: 1000,
    mbidOverrideCount: 1,
    mbidOverrideSizeBytes: 100,
    scrobbleExclusionCount: 0,
    scrobbleExclusionSizeBytes: 0,
    bookmarkCount: 1,
    bookmarkSizeBytes: 200,
    hasSettings: true,
    settingsSizeBytes: 748,
    stem: 'backup-a',
    serverUrl: 'https://music.example.com',
    username: 'user',
    deviceId: LOCAL_DEVICE,
    deviceName: 'Phone',
    deviceLabel: 'My Phone',
    ...overrides,
  };
}

const settingsSwitch = () => screen.UNSAFE_queryByType(Switch);

async function renderWith(current: BackupEntry[], other: BackupEntry[] = []) {
  mockListBackups.mockResolvedValue({ current, other });
  const onClose = jest.fn();
  render(<RestoreBackupSheet visible onClose={onClose} />);
  await waitFor(() => expect(mockListBackups).toHaveBeenCalled());
  return onClose;
}

function pressRow(e: BackupEntry) {
  fireEvent.press(screen.getAllByText(e.deviceLabel ?? i18n.t('unknownDevice'))[0]);
}

beforeEach(() => {
  jest.clearAllMocks();
  deviceIdentityStore.setState({ deviceId: LOCAL_DEVICE });
  authStore.setState({ serverUrl: 'https://music.example.com', primaryServerUrl: null, username: 'user' });
  mockRestoreBackup.mockResolvedValue({});
});

describe('RestoreBackupSheet', () => {
  it('lists with the current identity, or everything without a session', async () => {
    await renderWith([]);
    expect(mockListBackups).toHaveBeenCalledWith({ serverUrl: 'https://music.example.com', username: 'user' });
    expect(await screen.findByText(i18n.t('noBackupsAvailable'))).toBeTruthy();

    authStore.setState({ serverUrl: null, username: null });
    mockListBackups.mockClear();
    await renderWith([]);
    expect(mockListBackups).toHaveBeenCalledWith();
  });

  it('shows settings in the row detail and counts their size', async () => {
    await renderWith([entry()]);

    const detail = [
      i18n.t('backupScrobbleCount', { count: 2 }),
      i18n.t('backupMbidOverrideCount', { count: 1 }),
      i18n.t('backupBookmarkCount', { count: 1 }),
      i18n.t('settings'),
    ].join(', ');
    expect(await screen.findByText(`${detail} · ${formatBytes(2048)}`)).toBeTruthy();
  });

  it('leaves settings out of the row detail when the backup has none', async () => {
    await renderWith([entry({ hasSettings: false, settingsSizeBytes: 0 })]);

    const detail = [
      i18n.t('backupScrobbleCount', { count: 2 }),
      i18n.t('backupMbidOverrideCount', { count: 1 }),
      i18n.t('backupBookmarkCount', { count: 1 }),
    ].join(', ');
    expect(await screen.findByText(`${detail} · ${formatBytes(1300)}`)).toBeTruthy();
  });

  it('shows the settings switch only for a selected backup with settings', async () => {
    const withSettings = entry();
    const without = entry({ stem: 'backup-b', hasSettings: false, deviceLabel: 'Old Tablet' });
    await renderWith([withSettings, without]);
    await screen.findByText('My Phone');
    expect(settingsSwitch()).toBeNull();

    pressRow(without);
    expect(settingsSwitch()).toBeNull();

    pressRow(withSettings);
    expect(settingsSwitch()).toBeTruthy();
    expect(settingsSwitch()!.props.value).toBe(false);
  });

  it('restores without settings by default', async () => {
    const e = entry();
    await renderWith([e]);
    await screen.findByText('My Phone');
    pressRow(e);

    fireEvent.press(screen.getByText(i18n.t('restore')));
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    await act(async () => { await mockConfirm.mock.calls[0][0].onConfirm(); });

    expect(mockRestoreBackup).toHaveBeenCalledWith(e, 'replace', { settings: false });
  });

  it('passes the switch value to the restore and lists settings in the confirmation', async () => {
    const e = entry();
    await renderWith([e]);
    await screen.findByText('My Phone');
    pressRow(e);

    fireEvent(settingsSwitch()!, 'valueChange', true);
    fireEvent.press(screen.getByText(i18n.t('restore')));
    const { message, onConfirm } = mockConfirm.mock.calls[0][0];
    expect(message).toContain(i18n.t('settings'));
    await act(async () => { await onConfirm(); });

    expect(mockRestoreBackup).toHaveBeenCalledWith(e, 'replace', { settings: true });
  });

  it('turns the switch off again when another backup is selected', async () => {
    const a = entry();
    const b = entry({ stem: 'backup-b', deviceLabel: 'Old Tablet' });
    await renderWith([a, b]);
    await screen.findByText('My Phone');
    pressRow(a);
    fireEvent(settingsSwitch()!, 'valueChange', true);

    pressRow(b);

    expect(settingsSwitch()!.props.value).toBe(false);
  });

  it('offers Replace and Merge for another device, with the switch value', async () => {
    const e = entry({ deviceId: 'other-device', deviceLabel: null });
    await renderWith([], [e]);
    fireEvent.press(await screen.findByText(i18n.t('otherBackups')));
    pressRow(e);
    fireEvent(settingsSwitch()!, 'valueChange', true);

    fireEvent.press(screen.getByText(i18n.t('restore')));
    expect(mockConfirm).not.toHaveBeenCalled();
    const buttons = mockAlert.mock.calls[0][2];
    expect(buttons.map((b: { text: string }) => b.text)).toEqual([
      i18n.t('cancel'), i18n.t('restoreReplace'), i18n.t('restoreMerge'),
    ]);
    await act(async () => { await buttons[2].onPress(); });

    expect(mockRestoreBackup).toHaveBeenCalledWith(e, 'merge', { settings: true });
  });

  it('closes after a successful restore', async () => {
    const e = entry();
    const onClose = await renderWith([e]);
    await screen.findByText('My Phone');
    pressRow(e);
    fireEvent.press(screen.getByText(i18n.t('restore')));
    await act(async () => { await mockConfirm.mock.calls[0][0].onConfirm(); });

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows the failure and goes back to idle on the next tap', async () => {
    mockRestoreBackup.mockRejectedValue(new Error('boom'));
    const e = entry();
    await renderWith([e]);
    await screen.findByText('My Phone');
    pressRow(e);
    fireEvent.press(screen.getByText(i18n.t('restore')));
    await act(async () => { await mockConfirm.mock.calls[0][0].onConfirm(); });

    fireEvent.press(await screen.findByText(i18n.t('failedToRestoreTapToRetry')));

    expect(await screen.findByText(i18n.t('restore'))).toBeTruthy();
  });

  it('lists nothing until it is shown', async () => {
    mockListBackups.mockResolvedValue({ current: [entry()], other: [] });
    const onClose = jest.fn();
    const view = render(<RestoreBackupSheet visible={false} onClose={onClose} />);
    expect(mockListBackups).not.toHaveBeenCalled();

    view.rerender(<RestoreBackupSheet visible onClose={onClose} />);

    expect(await screen.findByText('My Phone')).toBeTruthy();
  });

  it('describes a backup holding only exclusions', async () => {
    const e = entry({
      scrobbleCount: 0, mbidOverrideCount: 0, bookmarkCount: 0, hasSettings: false,
      scrobbleExclusionCount: 3,
    });
    await renderWith([e]);
    await screen.findByText('My Phone');
    pressRow(e);

    fireEvent.press(screen.getByText(i18n.t('restore')));

    expect(mockConfirm.mock.calls[0][0].message).toContain(i18n.t('backupExclusionCount', { count: 3 }));
  });

  it('deselects a backup tapped twice', async () => {
    const e = entry();
    await renderWith([e]);
    await screen.findByText('My Phone');

    pressRow(e);
    pressRow(e);

    expect(settingsSwitch()).toBeNull();
  });

  it('collapses the other backups again', async () => {
    await renderWith([], [entry({ deviceId: 'other-device' })]);
    fireEvent.press(await screen.findByText(i18n.t('otherBackups')));
    expect(screen.getByText('My Phone')).toBeTruthy();

    fireEvent.press(screen.getByText(i18n.t('otherBackups')));

    expect(screen.queryByText('My Phone')).toBeNull();
  });

  it('closes on request', async () => {
    const onClose = await renderWith([entry()]);

    fireEvent.press(screen.getByText('close-sheet'));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('holds still while a restore runs', async () => {
    let finish: () => void = () => undefined;
    mockRestoreBackup.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    const a = entry();
    const b = entry({ stem: 'backup-b', deviceLabel: 'Old Tablet' });
    const onClose = await renderWith([a, b]);
    await screen.findByText('My Phone');
    pressRow(a);
    fireEvent.press(screen.getByText(i18n.t('restore')));
    act(() => { void mockConfirm.mock.calls[0][0].onConfirm(); });
    await waitFor(() => expect(screen.UNSAFE_queryByType(ActivityIndicator)).toBeTruthy());

    fireEvent.press(screen.getByText('close-sheet'));
    pressRow(b);

    expect(onClose).not.toHaveBeenCalled();
    expect(settingsSwitch()).toBeTruthy();
    await act(async () => { finish(); });
  });

  it('can close and restore again after a failure', async () => {
    mockRestoreBackup.mockRejectedValueOnce(new Error('boom'));
    const e = entry();
    const onClose = await renderWith([e]);
    await screen.findByText('My Phone');
    pressRow(e);
    fireEvent.press(screen.getByText(i18n.t('restore')));
    await act(async () => { await mockConfirm.mock.calls[0][0].onConfirm(); });
    fireEvent.press(await screen.findByText(i18n.t('failedToRestoreTapToRetry')));

    fireEvent.press(await screen.findByText(i18n.t('restore')));
    expect(mockConfirm).toHaveBeenCalledTimes(2);
    fireEvent.press(screen.getByText('close-sheet'));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('dims the selected restore button and rows while pressed', async () => {
    const e = entry();
    await renderWith([e]);
    await screen.findByText('My Phone');
    pressRow(e);

    const styles = screen.UNSAFE_root.findAll((node) => typeof node.props.style === 'function')
      .map((node) => node.props.style)
      .filter((style): style is (state: { pressed: boolean }) => unknown[] => typeof style === 'function')
      .map((style) => style({ pressed: true }));

    expect(styles.some((style) => style.includes(settingsStyles.pressed))).toBe(true);
    expect(styles.some((style) => style.some((item) => (item as { opacity?: number })?.opacity === 0.7)))
      .toBe(true);
  });
});
