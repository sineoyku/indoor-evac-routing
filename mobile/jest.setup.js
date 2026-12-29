/* eslint-env jest */

// Mocks for libraries whose native side does not exist under Jest.

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async key => (store.has(key) ? store.get(key) : null)),
      setItem: jest.fn(async (key, value) => {
        store.set(key, value);
      }),
      removeItem: jest.fn(async key => {
        store.delete(key);
      }),
      clear: jest.fn(async () => {
        store.clear();
      }),
    },
  };
});

jest.mock('react-native-ble-plx', () => {
  const State = {
    Unknown: 'Unknown',
    Resetting: 'Resetting',
    Unsupported: 'Unsupported',
    Unauthorized: 'Unauthorized',
    PoweredOff: 'PoweredOff',
    PoweredOn: 'PoweredOn',
  };
  const ScanMode = {
    Opportunistic: -1,
    LowPower: 0,
    Balanced: 1,
    LowLatency: 2,
  };
  class BleManager {
    state = jest.fn(async () => State.PoweredOff);
    onStateChange = jest.fn(() => ({ remove: jest.fn() }));
    startDeviceScan = jest.fn(async () => undefined);
    stopDeviceScan = jest.fn(async () => undefined);
    destroy = jest.fn(async () => undefined);
  }
  return { __esModule: true, BleManager, ScanMode, State };
});

jest.mock('react-native-permissions', () => {
  const RESULTS = {
    UNAVAILABLE: 'unavailable',
    DENIED: 'denied',
    BLOCKED: 'blocked',
    GRANTED: 'granted',
    LIMITED: 'limited',
  };
  return {
    __esModule: true,
    RESULTS,
    PERMISSIONS: { ANDROID: {}, IOS: {} },
    check: jest.fn(async () => RESULTS.DENIED),
    request: jest.fn(async () => RESULTS.DENIED),
    checkMultiple: jest.fn(async () => ({})),
    requestMultiple: jest.fn(async () => ({})),
    openSettings: jest.fn(async () => undefined),
  };
});

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    __esModule: true,
    SafeAreaProvider: ({ children }) => children,
    SafeAreaView: View,
    useSafeAreaInsets: () => insets,
  };
});
