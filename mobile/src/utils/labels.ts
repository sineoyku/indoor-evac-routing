import {
  AcademicTermType,
  BuildingFloor,
  EdgeState,
  NetworkXGraph,
  isCorridorNodeId,
} from '../types/evacuation';

const DAY_NAMES: Record<number, string> = {
  1: 'Monday',
  2: 'Tuesday',
  3: 'Wednesday',
  4: 'Thursday',
  5: 'Friday',
  6: 'Saturday',
};

const DAY_SHORT: Record<number, string> = {
  1: 'Mon (1)',
  2: 'Tue (2)',
  3: 'Wed (3)',
  4: 'Thu (4)',
  5: 'Fri (5)',
  6: 'Sat (6)',
};

/**
 * Formats exit IDs (`EXIT_MAIN`, `EXIT_NORTH`, `EXIT_SOUTH`) and labels returned
 * by either offline Reverse Dijkstra or the online central CCRP backend.
 */
export function formatExitLabel(
  exitIdOrLabel: string | null | undefined
): string {
  const raw = (exitIdOrLabel ?? '').trim();
  const normalized = raw.toLowerCase();

  if (
    raw === 'EXIT_MAIN' ||
    normalized === 'east main exit' ||
    normalized === 'main exit'
  ) {
    return 'East Main Exit';
  }

  if (
    raw === 'EXIT_NORTH' ||
    normalized === 'north main building exit' ||
    normalized === 'north main bldg exit' ||
    normalized === 'north building exit' ||
    normalized === 'north exit'
  ) {
    return 'North Main Building Exit';
  }

  if (
    raw === 'EXIT_SOUTH' ||
    normalized === 'south emergency exit' ||
    normalized === 'south exit'
  ) {
    return 'South Emergency Exit';
  }

  if (normalized === 'safe refuge area' || normalized === 'refuge area') {
    return 'Safe Refuge Area';
  }

  if (normalized === 'location unknown') {
    return 'Location Unknown';
  }

  return raw;
}

/**
 * Displays academic terms in English (`Fall`, `Spring`, `Summer`) while keeping
 * internal bundle/backend keys (`'Güz' | 'Bahar' | 'Yaz'`) intact.
 */
export function formatTermLabel(term: AcademicTermType | string): string {
  const norm = term.trim().toLowerCase();
  if (norm === 'güz' || norm === 'guz' || norm === 'fall') {
    return 'Fall';
  }
  if (norm === 'bahar' || norm === 'spring') {
    return 'Spring';
  }
  if (norm === 'yaz' || norm === 'summer') {
    return 'Summer';
  }
  return term;
}

export function formatDayName(day: number): string {
  return DAY_NAMES[day] ?? `Day ${day}`;
}

export function formatDayShort(day: number): string {
  return DAY_SHORT[day] ?? `D${day}`;
}

/**
 * Clean floor + class/corridor heading without raw corridor node IDs (`KOR`, `c0_2`, etc.).
 * Example: `Floor 4 • M404` or `Floor 4 • Corridor`.
 */
export function formatLocationHeading(
  floor: BuildingFloor | number,
  roomId: string,
  graph?: NetworkXGraph
): string {
  const placeName = isCorridorNodeId(roomId, graph) ? 'Corridor' : roomId;
  return `Floor ${floor} • ${placeName}`;
}

export function formatEdgeState(state: EdgeState): string {
  if (state === 'blocked') {
    return 'Blocked';
  }
  if (state === 'uncertain') {
    return 'Uncertain';
  }
  return 'Open';
}

export function formatOccupancyMode(mode: string): string {
  const norm = mode.trim().toLowerCase();
  if (norm === 'hybrid') {
    return 'Hybrid';
  }
  if (norm === 'live_only') {
    return 'Live Only';
  }
  if (norm === 'ml_only') {
    return 'ML Only';
  }
  return mode;
}
