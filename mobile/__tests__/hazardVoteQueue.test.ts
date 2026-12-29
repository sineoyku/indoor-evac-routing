import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  clearQueuedVotes,
  discardQueuedVote,
  queueVote,
  sendQueuedVotes,
} from '../src/services/hazardVoteQueue';

const NOW = new Date(2026, 11, 29, 10, 20).getTime();
const HOUR = 60 * 60 * 1000;
const EXIT_KEY = 'EXIT_MAIN<->c0_2';

const realFetch = globalThis.fetch;
const fetchMock = jest.fn();
const exitVote = (state: 'normal' | 'blocked', reportedAt = NOW) => ({
  edgeFrom: 'c0_2',
  edgeTo: 'EXIT_MAIN',
  state,
  reportedAt,
});
const sentBodies = () =>
  fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));

beforeEach(async () => {
  jest.useFakeTimers({ now: NOW });
  await AsyncStorage.clear();
  fetchMock
    .mockReset()
    .mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});

test('sends a queued vote once, with the time it was made', async () => {
  await queueVote(EXIT_KEY, exitVote('blocked', NOW - HOUR));

  expect(await sendQueuedVotes('user_1')).toEqual([EXIT_KEY]);
  expect(sentBodies()).toEqual([
    {
      user_id: 'user_1',
      edge_from: 'c0_2',
      edge_to: 'EXIT_MAIN',
      state: 'blocked',
      reported_at: (NOW - HOUR) / 1000,
    },
  ]);

  expect(await sendQueuedVotes('user_1')).toEqual([]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('keeps only the last vote for a passage', async () => {
  await queueVote(EXIT_KEY, exitVote('blocked', NOW - HOUR));
  await queueVote(EXIT_KEY, exitVote('normal'));
  await sendQueuedVotes('user_1');
  expect(sentBodies().map(b => b.state)).toEqual(['normal']);
});

test('keeps the vote when the server cannot be reached', async () => {
  await queueVote(EXIT_KEY, exitVote('blocked'));
  fetchMock.mockRejectedValueOnce(new Error('offline'));
  expect(await sendQueuedVotes('user_1')).toEqual([]);
  fetchMock.mockResolvedValueOnce({ ok: false, status: 503 });
  expect(await sendQueuedVotes('user_1')).toEqual([]);
  expect(await sendQueuedVotes('user_1')).toEqual([EXIT_KEY]);
});

test('drops a vote the server rejects', async () => {
  await queueVote(EXIT_KEY, exitVote('blocked'));
  fetchMock.mockResolvedValueOnce({ ok: false, status: 400 });
  expect(await sendQueuedVotes('user_1')).toEqual([]);
  await sendQueuedVotes('user_1');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('does not send a vote older than 2 hours', async () => {
  await queueVote(EXIT_KEY, exitVote('blocked', NOW - 2 * HOUR));
  expect(await sendQueuedVotes('user_1')).toEqual([]);
  expect(fetchMock).not.toHaveBeenCalled();
});

test('keeps a newer vote made while the older one is being sent', async () => {
  await queueVote(EXIT_KEY, exitVote('blocked', NOW - HOUR));
  fetchMock.mockImplementationOnce(async () => {
    await queueVote(EXIT_KEY, exitVote('normal'));
    return { ok: true, status: 200, json: async () => ({}) };
  });
  expect(await sendQueuedVotes('user_1')).toEqual([]);
  expect(await sendQueuedVotes('user_1')).toEqual([EXIT_KEY]);
  expect(sentBodies().map(b => b.state)).toEqual(['blocked', 'normal']);
});

test('does not send the same vote twice when called in parallel', async () => {
  await queueVote(EXIT_KEY, exitVote('blocked'));
  await Promise.all([sendQueuedVotes('user_1'), sendQueuedVotes('user_1')]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('discarded and cleared votes are not sent', async () => {
  await queueVote(EXIT_KEY, exitVote('blocked'));
  await discardQueuedVote(EXIT_KEY);
  await queueVote('c2_2<->c2_3', exitVote('blocked'));
  await clearQueuedVotes();
  await sendQueuedVotes('user_1');
  expect(fetchMock).not.toHaveBeenCalled();
});
