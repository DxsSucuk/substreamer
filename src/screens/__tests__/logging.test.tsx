jest.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      background: '#000',
      card: '#111',
      label: '#aaa',
      textPrimary: '#fff',
      textSecondary: '#888',
      primary: '#007AFF',
      separator: '#222',
    },
  }),
}));

jest.mock('expo-router/react-navigation', () => {
  const React = require('react');
  return { HeaderHeightContext: React.createContext(0) };
});

let mockMigrationLogExists = true;
let mockMigrationLogText: () => Promise<string> = async () => '';
jest.mock('expo-file-system', () => ({
  Paths: { document: 'file:///doc/' },
  File: jest.fn().mockImplementation((_dir: string, name: string) => ({
    get exists() { return name === 'migration-log.txt' ? mockMigrationLogExists : false; },
    size: 0,
    uri: `file:///doc/${name}`,
    text: () => mockMigrationLogText(),
    delete: jest.fn(),
  })),
}));

jest.mock('expo-sharing', () => ({ shareAsync: jest.fn() }));

jest.mock('../../components/BottomChrome', () => ({ BottomChrome: () => null }));
jest.mock('../../components/GradientBackground', () => ({
  GradientBackground: ({ children }: { children: React.ReactNode }) => children,
}));

function mockDiagnosticsStore() {
  const { create } = require('zustand');
  return create(() => ({
    enabled: false,
    logFileSize: null,
    refreshStatus: jest.fn(),
    setEnabled: jest.fn(),
    resetLog: jest.fn(),
  }));
}
jest.mock('../../store/audioDiagnosticsStore', () => ({ audioDiagnosticsStore: mockDiagnosticsStore() }));
jest.mock('../../store/remoteControlDiagnosticsStore', () => ({ remoteControlDiagnosticsStore: mockDiagnosticsStore() }));
jest.mock('../../store/imageCacheDiagnosticsStore', () => ({ imageCacheDiagnosticsStore: mockDiagnosticsStore() }));
jest.mock('../../store/librarySyncDiagnosticsStore', () => ({ librarySyncDiagnosticsStore: mockDiagnosticsStore() }));
jest.mock('../../store/voiceSearchDiagnosticsStore', () => ({ voiceSearchDiagnosticsStore: mockDiagnosticsStore() }));

import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';

import { LoggingScreen } from '../logging';

beforeEach(() => {
  mockMigrationLogExists = true;
  mockMigrationLogText = async () => '';
});

describe('LoggingScreen migration log', () => {
  it('shows the migration log once it is read', async () => {
    mockMigrationLogText = async () => 'task 1 done';
    render(<LoggingScreen />);
    await waitFor(() => expect(screen.getByText('task 1 done')).toBeTruthy());
  });

  it('shows the empty state when there is no migration log', async () => {
    mockMigrationLogExists = false;
    render(<LoggingScreen />);
    await waitFor(() => expect(screen.getByText('A log will be generated on the next app launch.')).toBeTruthy());
  });

  it('stops loading when the migration log cannot be read', async () => {
    mockMigrationLogText = () => Promise.reject(new Error('read failed'));
    render(<LoggingScreen />);
    await waitFor(() => expect(screen.getByText('A log will be generated on the next app launch.')).toBeTruthy());
  });
});
