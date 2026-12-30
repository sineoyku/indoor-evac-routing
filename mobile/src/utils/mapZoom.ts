/** Zoom and pan math for the floor map, kept apart from the touch handling. */

export interface Point {
  x: number;
  y: number;
}

export interface MapSize {
  width: number;
  height: number;
}

/** The visible part of the drawing: its top-left corner and the zoom level. */
export interface MapView {
  x: number;
  y: number;
  zoom: number;
}

export const FULL_VIEW: MapView = { x: 0, y: 0, zoom: 1 };
export const MAX_ZOOM = 4;

type Touches = ReadonlyArray<{ locationX: number; locationY: number }>;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function isZoomed(view: MapView): boolean {
  return view.zoom > 1.01;
}

export function touchCenter(touches: Touches): Point {
  const n = Math.max(1, touches.length);
  return {
    x: touches.reduce((sum, t) => sum + t.locationX, 0) / n,
    y: touches.reduce((sum, t) => sum + t.locationY, 0) / n,
  };
}

export function touchDistance(touches: Touches): number {
  if (touches.length < 2) {
    return 0;
  }
  return Math.hypot(
    touches[0].locationX - touches[1].locationX,
    touches[0].locationY - touches[1].locationY
  );
}

/**
 * The view after the fingers moved from `from` to `to` (screen points) and
 * spread by `scale`. The spot under the fingers stays under them, and the view
 * never leaves the drawing.
 */
export function dragView(
  start: MapView,
  from: Point,
  to: Point,
  scale: number,
  drawing: MapSize,
  screen: MapSize
): MapView {
  // The drawing is fitted into the screen area and centered, like the SVG does
  const fit = Math.min(
    screen.width / drawing.width,
    screen.height / drawing.height
  );
  if (!(fit > 0)) {
    return start;
  }
  const left = (screen.width - drawing.width * fit) / 2;
  const top = (screen.height - drawing.height * fit) / 2;

  const zoom = clamp(start.zoom * scale, 1, MAX_ZOOM);
  const spotX = start.x + (from.x - left) / fit / start.zoom;
  const spotY = start.y + (from.y - top) / fit / start.zoom;
  return {
    x: clamp(
      spotX - (to.x - left) / fit / zoom,
      0,
      drawing.width - drawing.width / zoom
    ),
    y: clamp(
      spotY - (to.y - top) / fit / zoom,
      0,
      drawing.height - drawing.height / zoom
    ),
    zoom,
  };
}
