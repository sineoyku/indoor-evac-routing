import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import { queueVote, sendQueuedVotes } from '../src/services/hazardVoteQueue';
import { ReportScreen } from '../src/screens/ReportScreen';
import { STORAGE_KEY } from '../src/services/localStorageService';

const EXIT_KEY = 'EXIT_MAIN<->c0_2';
const STAIR_KEY = 'S_north_F3<->S_north_F2';

const realFetch = globalThis.fetch;
beforeEach(async () => {
  await AsyncStorage.clear();
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('sends votes made offline when the app reconnects', async () => {
  await AsyncStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      currentRoomId: 'M401',
      isManualLocationOverride: true,
      localPairStates: { [EXIT_KEY]: 'blocked', [STAIR_KEY]: 'blocked' },
      deviceUserId: 'ios_test01',
      activeSession: { role: 'admin', identifier: 'admin' },
    }),
  );
  await queueVote(EXIT_KEY, {
    edgeFrom: 'c0_2',
    edgeTo: 'EXIT_MAIN',
    state: 'blocked',
    reportedAt: Date.now() - 60_000,
  });

  const paths: string[] = [];
  globalThis.fetch = jest.fn(async (url: string) => {
    const path = /\/api\/v1\/([a-z-]+)/.exec(url)?.[1];
    if (!path) {
      return { ok: false, status: 503 };
    }
    paths.push(path);
    const body = path === 'health' ? { status: 'ok', active_users: 1 } : {};
    return { ok: true, status: 200, json: async () => body };
  }) as unknown as typeof fetch;

  let app: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    app = ReactTestRenderer.create(<App />);
    await new Promise<void>(resolve => setTimeout(resolve, 500));
  });

  // Sent once, and before the route is requested
  expect(paths.filter(p => p === 'report-hazard')).toHaveLength(1);
  expect(paths.indexOf('report-hazard')).toBeLessThan(paths.indexOf('route'));

  // Only the vote that was sent is removed from the phone
  const saved = JSON.parse((await AsyncStorage.getItem(STORAGE_KEY)) ?? '{}');
  expect(saved.localPairStates).toEqual({ [STAIR_KEY]: 'blocked' });

  await ReactTestRenderer.act(async () => app.unmount());
});

test('queues a vote made without a connection', async () => {
  await AsyncStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      currentRoomId: 'M401',
      isManualLocationOverride: true,
      deviceUserId: 'ios_test01',
      activeSession: { role: 'admin', identifier: 'admin' },
    }),
  );
  const fetchMock = jest.fn().mockRejectedValue(new Error('offline'));
  globalThis.fetch = fetchMock as unknown as typeof fetch;

  let app: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    app = ReactTestRenderer.create(<App />);
    await new Promise<void>(resolve => setTimeout(resolve, 300));
  });
  await ReactTestRenderer.act(async () => {
    const report = app.root.findByType(ReportScreen).props;
    await report.onUpdatePassageState(report.passages[0], 'blocked');
  });
  await ReactTestRenderer.act(async () => app.unmount());

  fetchMock.mockReset().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({}),
  });
  expect(await sendQueuedVotes('ios_test01')).toHaveLength(1);
  const body = JSON.parse(fetchMock.mock.calls[0][1].body);
  expect(body.state).toBe('blocked');
  expect(Math.abs(body.reported_at - Date.now() / 1000)).toBeLessThan(10);
});
