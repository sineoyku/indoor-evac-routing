import { getOfflineOccupancy } from '../src/services/offlineOccupancyService';
import golden from './fixtures/ccrp_golden.json';

describe('offline occupancy matches the backend', () => {
  test.each(golden.scenarios.map(s => [s.name, s] as const))(
    '%s',
    (_name, s) => {
      const { rooms } = getOfflineOccupancy(s.params);
      const counts = Object.fromEntries(
        Object.entries(rooms).map(([id, room]) => [id, room.count]),
      );
      expect(counts).toEqual(s.occupancy);
    },
  );
});
