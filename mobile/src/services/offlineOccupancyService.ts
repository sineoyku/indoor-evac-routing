import offlineBundleRaw from '../data/offline_occupancy_bundle.json';

export type AcademicTerm = 'Güz' | 'Bahar' | 'Yaz';

export interface BundleRoomEntry {
  raw: number;
  conf: number;
}

export interface OfflineOccupancyBundle {
  building: string;
  model: string;
  base_year: number;
  annual_growth_rate: number;
  supported_years: number[];
  default_alpha: number;
  valid_for: string;
  usage_note?: string;
  total_building_capacity: number;
  slots: string[];
  slot_minutes: number[];
  days: Record<string, string>;
  terms: AcademicTerm[];
  room_capacities: Record<string, number>;
  schedule: Record<string, Record<string, BundleRoomEntry>>;
}

export interface AcademicContext {
  term: AcademicTerm;
  day: number;
  dayName: string;
  slot: string;
  year: number;
}

export interface OfflineOccupancyOptions {
  term?: string;
  day?: number;
  slot?: string;
  year?: number;
  alpha?: number;
  now?: Date;
}

export interface RoomOfflineEstimate {
  roomId: string;
  count: number;
  raw_enrolled_pred: number;
  raw_2024: number;
  confidence: number;
  capacity: number;
  inBundle: boolean;
  term: AcademicTerm;
  day: number;
  slot: string;
  year: number;
  alpha: number;
  scheduleKey: string;
}

export interface OfflineOccupancySummary {
  building: string;
  model: string;
  term: AcademicTerm;
  day: number;
  dayName: string;
  slot: string;
  year: number;
  alpha: number;
  baseYear: number;
  annualGrowthRate: number;
  growthMultiplier: number;
  scheduleKey: string;
  roomCount: number;
  totalBuildingCapacity: number;
  totalEstimatedOccupancy: number;
  totalRawEnrolledPred: number;
  fillRatePct: number;
  rooms: Record<string, RoomOfflineEstimate>;
}

const bundle = offlineBundleRaw as OfflineOccupancyBundle;

const MIN_SUPPORTED_YEAR = Math.min(...bundle.supported_years);
const MAX_SUPPORTED_YEAR = Math.max(...bundle.supported_years);

const TERM_LOOKUP: Record<string, AcademicTerm> = {
  'güz': 'Güz',
  guz: 'Güz',
  fall: 'Güz',
  bahar: 'Bahar',
  spring: 'Bahar',
  yaz: 'Yaz',
  summer: 'Yaz',
};

/**
 * Normalize a free-text term string into one of the bundle's canonical Turkish terms.
 */
export function normalizeAcademicTerm(term?: string): AcademicTerm {
  if (!term) {
    return 'Güz';
  }
  const trimmed = term.trim();
  if (trimmed === 'Güz' || trimmed === 'Bahar' || trimmed === 'Yaz') {
    return trimmed;
  }
  return TERM_LOOKUP[trimmed.toLowerCase()] ?? 'Güz';
}

/**
 * Clamp any year into the supported 2025-2030 forecast horizon.
 */
export function clampSupportedYear(year: number): number {
  if (!Number.isFinite(year)) {
    return bundle.supported_years[0] ?? 2026;
  }
  const rounded = Math.round(year);
  return Math.min(MAX_SUPPORTED_YEAR, Math.max(MIN_SUPPORTED_YEAR, rounded));
}

/**
 * Resolve an arbitrary day number (1..7 or JS 0..6) into the bundle's 1..6 range (Mon..Sat).
 */
export function clampAcademicDay(day: number): number {
  const rounded = Math.round(day);
  if (rounded >= 1 && rounded <= 6) {
    return rounded;
  }
  // Sunday (0 or 7) falls back to Monday (1) so a valid schedule entry is always returned.
  return 1;
}

/**
 * Resolve a "HH:MM" string or total minutes since midnight to the nearest official IEU slot (08:30..20:30).
 */
export function resolveNearestSlot(slotOrMinutes: string | number): string {
  if (typeof slotOrMinutes === 'string') {
    const trimmed = slotOrMinutes.trim();
    if (bundle.slots.includes(trimmed)) {
      return trimmed;
    }
    const parts = trimmed.split(':');
    if (parts.length === 2) {
      const hh = Number(parts[0]);
      const mm = Number(parts[1]);
      if (Number.isFinite(hh) && Number.isFinite(mm)) {
        return resolveNearestSlot(hh * 60 + mm);
      }
    }
    return bundle.slots[0] ?? '10:20';
  }

  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < bundle.slot_minutes.length; i += 1) {
    const diff = Math.abs(bundle.slot_minutes[i] - slotOrMinutes);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bundle.slots[bestIdx] ?? '10:20';
}

const CLASS_HOURS_START_MIN = 8 * 60;
const CLASS_HOURS_END_MIN = 21 * 60 + 30;

/**
 * True when no classes are held: all weekend, and weekdays before 08:00 or after 21:30.
 */
export function isOutsideClassHours(now: Date = new Date()): boolean {
  const jsDay = now.getDay(); // 0=Sun, 6=Sat
  if (jsDay === 0 || jsDay === 6) {
    return true;
  }
  const minutes = now.getHours() * 60 + now.getMinutes();
  return minutes < CLASS_HOURS_START_MIN || minutes > CLASS_HOURS_END_MIN;
}

/**
 * Derive current academic term (Güz: Sep-Jan, Bahar: Feb-Jun, Yaz: Jul-Aug),
 * day (1..6), nearest official IEU slot (08:30..20:30), and clamped year (2025..2030)
 * from the system clock (or an optional Date).
 */
export function getCurrentAcademicContext(now: Date = new Date()): AcademicContext {
  const month = now.getMonth() + 1; // 1..12
  let term: AcademicTerm;
  if (month >= 9 || month === 1) {
    term = 'Güz';
  } else if (month >= 2 && month <= 6) {
    term = 'Bahar';
  } else {
    term = 'Yaz';
  }

  const jsDay = now.getDay(); // 0=Sun, 1=Mon..6=Sat
  const day = clampAcademicDay(jsDay === 0 ? 1 : jsDay);
  const minutesSinceMidnight = now.getHours() * 60 + now.getMinutes();
  const slot = resolveNearestSlot(minutesSinceMidnight);
  const year = clampSupportedYear(now.getFullYear());

  return {
    term,
    day,
    dayName: bundle.days[String(day)] ?? `Day ${day}`,
    slot,
    year,
  };
}

/**
 * Derive initial Demo Date/Time values from the system clock (or an optional Date).
 * If the clock year is outside the supported 2025-2030 horizon, fall back to the
 * leftmost selector defaults (2025, Güz/Fall, Mon (1), 08:30).
 */
export function getInitialDemoTimeFromClock(now: Date = new Date()): {
  year: number;
  term: AcademicTerm;
  day: number;
  slot: string;
} {
  const rawYear = now.getFullYear();
  if (rawYear < MIN_SUPPORTED_YEAR || rawYear > MAX_SUPPORTED_YEAR) {
    return {
      year: MIN_SUPPORTED_YEAR,
      term: 'Güz',
      day: 1,
      slot: bundle.slots[0] ?? '08:30',
    };
  }
  const ctx = getCurrentAcademicContext(now);
  return {
    year: ctx.year,
    term: ctx.term,
    day: ctx.day,
    slot: ctx.slot,
  };
}

function resolveOptions(options?: OfflineOccupancyOptions): {
  term: AcademicTerm;
  day: number;
  dayName: string;
  slot: string;
  year: number;
  alpha: number;
  scheduleKey: string;
  growthMultiplier: number;
  isBuildingEmpty: boolean;
} {
  const ctx = getCurrentAcademicContext(options?.now);
  const term = options?.term ? normalizeAcademicTerm(options.term) : ctx.term;
  const day = options?.day !== undefined ? clampAcademicDay(options.day) : ctx.day;
  const slot = options?.slot ? resolveNearestSlot(options.slot) : ctx.slot;
  const year =
    options?.year !== undefined ? clampSupportedYear(options.year) : ctx.year;
  const alpha =
    options?.alpha !== undefined && Number.isFinite(options.alpha)
      ? Math.max(0, options.alpha)
      : bundle.default_alpha ?? 0.7;

  const yearsDelta = Math.max(0, year - bundle.base_year);
  const growthMultiplier = Math.pow(1 + bundle.annual_growth_rate, yearsDelta);
  const scheduleKey = `${term}_${day}_${slot}`;
  // A day or slot chosen by hand (demo time) always uses the forecast.
  const isBuildingEmpty =
    options?.day === undefined &&
    options?.slot === undefined &&
    isOutsideClassHours(options?.now);

  return {
    term,
    day,
    dayName: bundle.days[String(day)] ?? `Day ${day}`,
    slot,
    year,
    alpha,
    scheduleKey,
    growthMultiplier,
    isBuildingEmpty,
  };
}

function computeRoomEstimate(
  roomId: string,
  resolved: ReturnType<typeof resolveOptions>
): RoomOfflineEstimate {
  const slotTable = bundle.schedule[resolved.scheduleKey];
  const entry = slotTable ? slotTable[roomId] : undefined;
  const capacity = bundle.room_capacities[roomId];

  if (!entry || capacity === undefined) {
    return {
      roomId,
      count: 0,
      raw_enrolled_pred: 0,
      raw_2024: 0,
      confidence: 0,
      capacity: capacity ?? 0,
      inBundle: false,
      term: resolved.term,
      day: resolved.day,
      slot: resolved.slot,
      year: resolved.year,
      alpha: resolved.alpha,
      scheduleKey: resolved.scheduleKey,
    };
  }

  const rawEnrolledPred = resolved.isBuildingEmpty
    ? 0
    : Math.min(
        capacity,
        Math.max(0, Math.round(entry.raw * resolved.growthMultiplier))
      );
  const count = Math.min(
    capacity,
    Math.max(0, Math.round(rawEnrolledPred * resolved.alpha))
  );

  return {
    roomId,
    count,
    raw_enrolled_pred: rawEnrolledPred,
    raw_2024: entry.raw,
    confidence: Math.round(entry.conf * 1000) / 1000,
    capacity,
    inBundle: true,
    term: resolved.term,
    day: resolved.day,
    slot: resolved.slot,
    year: resolved.year,
    alpha: resolved.alpha,
    scheduleKey: resolved.scheduleKey,
  };
}

/**
 * Compute trend-adjusted 2025-2030 offline KNN occupancy estimates for all 35 M Block rooms
 * plus total building occupancy and fill rate.
 */
export function getOfflineOccupancy(
  options?: OfflineOccupancyOptions
): OfflineOccupancySummary {
  const resolved = resolveOptions(options);
  const rooms: Record<string, RoomOfflineEstimate> = {};
  let totalEstimatedOccupancy = 0;
  let totalRawEnrolledPred = 0;

  const roomIds = Object.keys(bundle.room_capacities);
  for (const roomId of roomIds) {
    const est = computeRoomEstimate(roomId, resolved);
    rooms[roomId] = est;
    totalEstimatedOccupancy += est.count;
    totalRawEnrolledPred += est.raw_enrolled_pred;
  }

  const totalBuildingCapacity = bundle.total_building_capacity;
  const fillRatePct =
    totalBuildingCapacity > 0
      ? Math.round((totalEstimatedOccupancy / totalBuildingCapacity) * 10000) /
        100
      : 0;

  return {
    building: bundle.building,
    model: bundle.model,
    term: resolved.term,
    day: resolved.day,
    dayName: resolved.dayName,
    slot: resolved.slot,
    year: resolved.year,
    alpha: resolved.alpha,
    baseYear: bundle.base_year,
    annualGrowthRate: bundle.annual_growth_rate,
    growthMultiplier: Math.round(resolved.growthMultiplier * 10000) / 10000,
    scheduleKey: resolved.scheduleKey,
    roomCount: roomIds.length,
    totalBuildingCapacity,
    totalEstimatedOccupancy,
    totalRawEnrolledPred,
    fillRatePct,
    rooms,
  };
}

/**
 * Return the offline trend-adjusted KNN estimate for a single room:
 * `count`, `raw_enrolled_pred`, `confidence`, and capacity metadata.
 */
export function getRoomOfflineEstimate(
  roomId: string,
  options?: OfflineOccupancyOptions
): RoomOfflineEstimate {
  const resolved = resolveOptions(options);
  return computeRoomEstimate(roomId, resolved);
}

export function getOfflineBundleMetadata() {
  return {
    building: bundle.building,
    model: bundle.model,
    baseYear: bundle.base_year,
    annualGrowthRate: bundle.annual_growth_rate,
    supportedYears: [...bundle.supported_years],
    defaultAlpha: bundle.default_alpha,
    totalBuildingCapacity: bundle.total_building_capacity,
    roomCount: Object.keys(bundle.room_capacities).length,
    slots: [...bundle.slots],
  };
}
