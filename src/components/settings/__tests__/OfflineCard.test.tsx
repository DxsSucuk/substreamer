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
      red: '#ff0000',
      inputBg: '#000000',
    },
  }),
}));

const mockConfirm = jest.fn();
jest.mock('../../../hooks/useThemedAlert', () => ({
  useThemedAlert: () => ({ alert: jest.fn(), confirm: mockConfirm }),
}));

const mockWifi = {
  currentSSID: null as string | null,
  ssidReadFailed: false,
  notOnWifi: false,
  refreshSSID: jest.fn(),
};
jest.mock('../../../hooks/useHomeWifiSetup', () => ({
  useHomeWifiSetup: () => mockWifi,
}));

let mockHomeWifiSupported = true;
const mockCheckLocationPermission = jest.fn();
const mockRequestLocationPermission = jest.fn();
const mockOpenAppSettings = jest.fn();
jest.mock('../../../services/autoOfflineService', () => ({
  get HOME_WIFI_SUPPORTED() {
    return mockHomeWifiSupported;
  },
  checkLocationPermission: () => mockCheckLocationPermission(),
  requestLocationPermission: () => mockRequestLocationPermission(),
  openAppSettings: () => mockOpenAppSettings(),
}));

const mockPreventRemove: {
  enabled: boolean;
  callback: ((e: { repeat: () => void }) => void) | null;
} = { enabled: false, callback: null };
jest.mock('expo-router', () => ({
  usePreventRemove: (enabled: boolean, callback: (e: { repeat: () => void }) => void) => {
    mockPreventRemove.enabled = enabled;
    mockPreventRemove.callback = callback;
  },
}));

jest.mock('../../BottomSheet', () => ({
  BottomSheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => {
    const { View } = require('react-native');
    const React = require('react');
    return visible ? React.createElement(View, { testID: 'ssid-sheet' }, children) : null;
  },
}));

import React from 'react';
import { Alert, Platform, Switch } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import i18n from '../../../i18n/i18n';
import { autoOfflineStore } from '../../../store/autoOfflineStore';
import { offlineModeStore } from '../../../store/offlineModeStore';
import { OfflineCard } from '../OfflineCard';

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

function setAuto(state: Partial<ReturnType<typeof autoOfflineStore.getState>>) {
  autoOfflineStore.setState({
    enabled: true,
    mode: 'wifi-only',
    homeSSIDs: [],
    locationPermissionGranted: false,
    ...state,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockHomeWifiSupported = true;
  mockWifi.currentSSID = null;
  mockWifi.ssidReadFailed = false;
  mockWifi.notOnWifi = false;
  mockWifi.refreshSSID.mockResolvedValue(undefined);
  mockCheckLocationPermission.mockResolvedValue(true);
  mockRequestLocationPermission.mockResolvedValue(true);
  mockPreventRemove.enabled = false;
  mockPreventRemove.callback = null;
  offlineModeStore.setState({ offlineMode: false, showInFilterBar: false });
  setAuto({ enabled: false });
});

describe('OfflineCard home Wi-Fi option', () => {
  it('offers home Wi-Fi when the build can read the Wi-Fi name', () => {
    setAuto({});
    render(<OfflineCard />);

    expect(screen.getByText(t('wifiOnly'))).toBeTruthy();
    expect(screen.getByText(t('homeWifi'))).toBeTruthy();
  });

  it('hides home Wi-Fi when the build cannot read the Wi-Fi name', () => {
    mockHomeWifiSupported = false;
    setAuto({});
    render(<OfflineCard />);

    expect(screen.getByText(t('wifiOnly'))).toBeTruthy();
    expect(screen.queryByText(t('homeWifi'))).toBeNull();
  });
});

describe('OfflineCard switches', () => {
  it('toggles offline mode, the filter bar entry and auto offline', () => {
    render(<OfflineCard />);
    const [offline, filterBar, auto] = screen.UNSAFE_getAllByType(Switch);

    fireEvent(offline, 'valueChange', true);
    fireEvent(filterBar, 'valueChange', true);
    fireEvent(auto, 'valueChange', true);

    expect(offlineModeStore.getState().offlineMode).toBe(true);
    expect(offlineModeStore.getState().showInFilterBar).toBe(true);
    expect(autoOfflineStore.getState().enabled).toBe(true);
  });

  it('hides the mode rows while auto offline is off', () => {
    render(<OfflineCard />);

    expect(screen.queryByText(t('wifiOnly'))).toBeNull();
  });
});

describe('OfflineCard mode selection', () => {
  it('selects Wi-Fi only without reading the network', () => {
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true, homeSSIDs: ['Home'] });
    render(<OfflineCard />);
    mockCheckLocationPermission.mockClear();

    fireEvent.press(screen.getByText(t('wifiOnly')));

    expect(autoOfflineStore.getState().mode).toBe('wifi-only');
    expect(mockCheckLocationPermission).not.toHaveBeenCalled();
  });

  it('selects home Wi-Fi and reads the network with the permission result', async () => {
    setAuto({});
    mockCheckLocationPermission.mockResolvedValue(false);
    render(<OfflineCard />);

    fireEvent.press(screen.getByText(t('homeWifi')));

    expect(autoOfflineStore.getState().mode).toBe('home-wifi');
    await waitFor(() => expect(mockWifi.refreshSSID).toHaveBeenCalledWith(false));
  });
});

describe('OfflineCard location permission', () => {
  const hint = () =>
    Platform.OS === 'ios' ? t('locationPermissionHintIos') : t('locationPermissionHintAndroid');

  it('asks for the permission and reads the network once granted', async () => {
    setAuto({ mode: 'home-wifi' });
    render(<OfflineCard />);

    expect(screen.getByText(hint())).toBeTruthy();
    fireEvent.press(screen.getByText(t('grantPermission')));

    await waitFor(() => expect(mockWifi.refreshSSID).toHaveBeenCalledWith(true));
    expect(mockOpenAppSettings).not.toHaveBeenCalled();
  });

  it('opens the app settings when the permission is refused', async () => {
    mockRequestLocationPermission.mockResolvedValue(false);
    setAuto({ mode: 'home-wifi' });
    render(<OfflineCard />);

    fireEvent.press(screen.getByText(t('grantPermission')));

    await waitFor(() => expect(mockOpenAppSettings).toHaveBeenCalled());
  });
});

describe('OfflineCard Wi-Fi name read failures', () => {
  it('offers the permission again when networks are saved', async () => {
    mockWifi.ssidReadFailed = true;
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true, homeSSIDs: ['Home'] });
    render(<OfflineCard />);

    const message = Platform.OS === 'ios'
      ? t('ssidReadFailedWithNetworksIos')
      : t('ssidReadFailedWithNetworksAndroid');
    expect(screen.getByText(message)).toBeTruthy();
    fireEvent.press(screen.getByText(t('grantPermission')));

    await waitFor(() => expect(mockRequestLocationPermission).toHaveBeenCalled());
  });

  it('offers a retry when no network is saved', async () => {
    mockWifi.ssidReadFailed = true;
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true });
    render(<OfflineCard />);

    expect(screen.getByText(t('ssidReadFailedNoNetworks'))).toBeTruthy();
    fireEvent.press(screen.getByText(t('tryAgain')));

    await waitFor(() => expect(mockWifi.refreshSSID).toHaveBeenCalledWith(true));
    expect(mockRequestLocationPermission).not.toHaveBeenCalled();
  });
});

describe('OfflineCard off Wi-Fi', () => {
  it('asks to connect, with the manual hint when no network is saved', () => {
    mockWifi.notOnWifi = true;
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true });
    render(<OfflineCard />);

    expect(screen.getByText(t('connectToWifiWithManualHint'))).toBeTruthy();
  });

  it('asks to connect when networks are saved', () => {
    mockWifi.notOnWifi = true;
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true, homeSSIDs: ['Home'] });
    render(<OfflineCard />);

    expect(screen.getByText(t('connectToWifi'))).toBeTruthy();
  });
});

describe('OfflineCard saved networks', () => {
  it('adds the current network from its row', () => {
    mockWifi.currentSSID = 'Cafe';
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true, homeSSIDs: ['Home'] });
    render(<OfflineCard />);

    fireEvent.press(screen.getByText(t('add')));

    expect(autoOfflineStore.getState().homeSSIDs).toEqual(['Home', 'Cafe']);
  });

  it('adds the detected network from the first-time setup', () => {
    mockWifi.currentSSID = 'Home';
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true });
    render(<OfflineCard />);

    expect(screen.getByText(t('currentNetworkDetected'))).toBeTruthy();
    expect(screen.getByDisplayValue('Home')).toBeTruthy();
    // The current-network row and the setup area both offer Add; the setup area is last.
    const adds = screen.getAllByText(t('add'));
    fireEvent.press(adds[adds.length - 1]);

    expect(autoOfflineStore.getState().homeSSIDs).toEqual(['Home']);
  });

  it('ignores an empty first-time setup entry', () => {
    mockWifi.currentSSID = 'Home';
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true });
    render(<OfflineCard />);

    fireEvent.changeText(screen.getByDisplayValue('Home'), '  ');
    const adds = screen.getAllByText(t('add'));
    fireEvent.press(adds[adds.length - 1]);

    expect(autoOfflineStore.getState().homeSSIDs).toEqual([]);
  });

  it('adds a network by name, prefilled with the current one', () => {
    mockWifi.currentSSID = 'Cafe';
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true, homeSSIDs: ['Home'] });
    render(<OfflineCard />);

    fireEvent.press(screen.getByText(t('addNetwork')));
    expect(screen.getByTestId('ssid-sheet')).toBeTruthy();
    expect(screen.getByDisplayValue('Cafe')).toBeTruthy();
    fireEvent.changeText(screen.getByDisplayValue('Cafe'), ' Office ');
    // The sheet's own Add button is rendered last.
    const adds = screen.getAllByText(t('add'));
    fireEvent.press(adds[adds.length - 1]);

    expect(autoOfflineStore.getState().homeSSIDs).toEqual(['Home', 'Office']);
    expect(screen.queryByTestId('ssid-sheet')).toBeNull();
  });

  it('closes the sheet without saving an empty name or on cancel', () => {
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true, homeSSIDs: ['Home'] });
    render(<OfflineCard />);

    fireEvent.press(screen.getByText(t('addNetwork')));
    fireEvent.press(screen.getByText(t('add')));
    expect(screen.queryByTestId('ssid-sheet')).toBeNull();

    fireEvent.press(screen.getByText(t('addNetwork')));
    fireEvent.press(screen.getByText(t('cancel')));
    expect(screen.queryByTestId('ssid-sheet')).toBeNull();
    expect(autoOfflineStore.getState().homeSSIDs).toEqual(['Home']);
  });

  it('renames a saved network', () => {
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true, homeSSIDs: ['Home', 'Work'] });
    render(<OfflineCard />);

    fireEvent.press(screen.getAllByTestId('icon-pencil')[1]);
    expect(screen.getByText(t('editNetwork'))).toBeTruthy();
    fireEvent.changeText(screen.getByDisplayValue('Work'), 'Office');
    fireEvent.press(screen.getByText(t('save')));

    expect(autoOfflineStore.getState().homeSSIDs).toEqual(['Home', 'Office']);
  });

  it('removes a saved network after confirmation', () => {
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true, homeSSIDs: ['Home'] });
    render(<OfflineCard />);

    fireEvent.press(screen.getByTestId('icon-close-circle-outline'));
    expect(mockConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: t('removeNetwork'),
      message: t('removeNetworkMessage', { ssid: 'Home' }),
    }));
    act(() => mockConfirm.mock.calls[0][0].onConfirm());

    expect(autoOfflineStore.getState().homeSSIDs).toEqual([]);
  });
});

describe('OfflineCard leaving with an incomplete home Wi-Fi setup', () => {
  function leave(buttonIndex: number) {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const repeat = jest.fn();
    act(() => mockPreventRemove.callback!({ repeat }));
    const buttons = alertSpy.mock.calls[0][2]!;
    act(() => buttons[buttonIndex].onPress!());
    alertSpy.mockRestore();
    return repeat;
  }

  it('does not hold navigation when the setup is complete', () => {
    setAuto({ mode: 'home-wifi', locationPermissionGranted: true, homeSSIDs: ['Home'] });
    render(<OfflineCard />);

    expect(mockPreventRemove.enabled).toBe(false);
  });

  it('keeps auto offline on when the user chooses to', () => {
    setAuto({ mode: 'home-wifi' });
    render(<OfflineCard />);
    expect(mockPreventRemove.enabled).toBe(true);

    const repeat = leave(0);

    expect(repeat).toHaveBeenCalled();
    expect(autoOfflineStore.getState().enabled).toBe(true);
    expect(mockPreventRemove.enabled).toBe(false);
  });

  it('turns auto offline off when the user chooses to', () => {
    setAuto({ mode: 'home-wifi' });
    render(<OfflineCard />);

    const repeat = leave(1);

    expect(repeat).toHaveBeenCalled();
    expect(autoOfflineStore.getState().enabled).toBe(false);
  });
});
