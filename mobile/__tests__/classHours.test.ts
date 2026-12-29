import {
  fetchCentralRoute,
  triggerFreeze,
} from '../src/services/backendApiService';
import { getOfflineOccupancy } from '../src/services/offlineOccupancyService';

// 28 Dec 2026 is a Monday.
const at = (day: number, hour: number, minute: number) =>
  new Date(2026, 11, day, hour, minute);

const CLOSED: [string, Date][] = [
  ['Monday 07:59', at(28, 7, 59)],
  ['Monday 21:31', at(28, 21, 31)],
  ['Tuesday 03:00', at(29, 3, 0)],
  ['Saturday 10:20', at(26, 10, 20)],
  ['Sunday 10:20', at(27, 10, 20)],
];
const OPEN: [string, Date][] = [
  ['Monday 08:00', at(28, 8, 0)],
  ['Monday 10:20', at(28, 10, 20)],
  ['Friday 21:30', at(25, 21, 30)],
];
const DEMO_SATURDAY = { term: 'Güz', day: 6, slot: '09:25', year: 2026 };

describe('offline occupancy', () => {
  test.each(CLOSED)('is zero on %s', (_name, now) => {
    const summary = getOfflineOccupancy({ now });
    expect(summary.totalEstimatedOccupancy).toBe(0);
    expect(Object.values(summary.rooms).every(r => r.count === 0)).toBe(true);
  });

  test.each(OPEN)('uses the forecast on %s', (_name, now) => {
    expect(
      getOfflineOccupancy({ now }).totalEstimatedOccupancy,
    ).toBeGreaterThan(0);
  });

  test('keeps the forecast for a demo time chosen by hand', () => {
    const summary = getOfflineOccupancy({ ...DEMO_SATURDAY, now: at(27, 3, 0) });
    expect(summary.totalEstimatedOccupancy).toBe(817);
  });
});

describe('backend requests', () => {
  const realFetch = globalThis.fetch;
  const fetchMock = jest.fn();

  beforeEach(() => {
    jest.useFakeTimers();
    fetchMock.mockReset().mockResolvedValue({ ok: false });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = realFetch;
  });

  const routeUrl = async (options?: typeof DEMO_SATURDAY) => {
    await fetchCentralRoute('M401', 'student', options);
    return fetchMock.mock.calls[0][0] as string;
  };
  const freezeBody = async (options?: typeof DEMO_SATURDAY) => {
    await triggerFreeze(options);
    return JSON.parse(fetchMock.mock.calls[0][1].body);
  };

  test.each(CLOSED)('count only app users on %s', async (_name, now) => {
    jest.setSystemTime(now);
    expect(await routeUrl()).toContain('mode=live_only');
    fetchMock.mockClear();
    expect(await freezeBody()).toMatchObject({ mode: 'live_only' });
  });

  test.each(OPEN)('keep the default mode on %s', async (_name, now) => {
    jest.setSystemTime(now);
    expect(await routeUrl()).not.toContain('mode=');
    fetchMock.mockClear();
    expect(await freezeBody()).not.toHaveProperty('mode');
  });

  test('keep the default mode for a demo time chosen by hand', async () => {
    jest.setSystemTime(at(27, 3, 0));
    expect(await routeUrl(DEMO_SATURDAY)).not.toContain('mode=');
    fetchMock.mockClear();
    expect(await freezeBody(DEMO_SATURDAY)).not.toHaveProperty('mode');
  });
});
