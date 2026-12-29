export interface SeismicEvent {
  id: string;
  title: string;
  magnitude: number;
  distanceKm: number;
  timestamp: number;
}

const M_BLOCK_LAT = 38.3883;
const M_BLOCK_LON = 27.045;

const MAX_DISTANCE_KM = 80;
const MIN_MAGNITUDE = 4.0;
const MAX_EVENT_AGE_MS = 120000;
const FETCH_TIMEOUT_MS = 5000;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function calculateDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const earthRadiusKm = 6371;
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
}

export async function checkNearbyEarthquake(): Promise<SeismicEvent | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const startTime = new Date(Date.now() - MAX_EVENT_AGE_MS).toISOString();
    const url =
      `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson` +
      `&starttime=${encodeURIComponent(startTime)}` +
      `&latitude=${M_BLOCK_LAT}` +
      `&longitude=${M_BLOCK_LON}` +
      `&maxradiuskm=${MAX_DISTANCE_KM}` +
      `&minmagnitude=${MIN_MAGNITUDE}`;

    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    const features = data?.features;

    if (!Array.isArray(features) || features.length === 0) {
      return null;
    }

    const latest = features[0];
    const [lon, lat] = latest.geometry.coordinates;
    const distanceKm = calculateDistanceKm(
      M_BLOCK_LAT,
      M_BLOCK_LON,
      lat,
      lon
    );

    if (distanceKm <= MAX_DISTANCE_KM) {
      return {
        id: String(latest.id),
        title: String(latest.properties?.place || 'Nearby Seismic Activity'),
        magnitude: Number(latest.properties?.mag || 0),
        distanceKm: Math.round(distanceKm * 10) / 10,
        timestamp: Number(latest.properties?.time || Date.now()),
      };
    }

    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}