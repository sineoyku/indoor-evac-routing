import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Path } from 'react-native-svg';
import { FloorPlanMap } from '../src/components/FloorMapPlan';
import floorShapes from '../src/data/floorShapes.json';
import graph from '../src/data/mBlockGraph.json';
import { FULL_VIEW, MAX_ZOOM, dragView } from '../src/utils/mapZoom';

const DRAWING = { width: 340, height: 445 };
// Wider than the drawing, so the drawing is centered with empty sides
const SCREEN = { width: 361, height: 400 };
const FIT = 400 / 445;
const LEFT = (361 - 340 * FIT) / 2;

const drag = (
  view: typeof FULL_VIEW,
  from: [number, number],
  to: [number, number],
  scale: number
) =>
  dragView(
    view,
    { x: from[0], y: from[1] },
    { x: to[0], y: to[1] },
    scale,
    DRAWING,
    SCREEN
  );

const spotUnder = (view: typeof FULL_VIEW, x: number, y: number) => [
  view.x + (x - LEFT) / FIT / view.zoom,
  view.y + y / FIT / view.zoom,
];

test('zooming keeps the spot between the fingers in place', () => {
  const view = drag(FULL_VIEW, [150, 180], [150, 180], 2);
  expect(view.zoom).toBe(2);
  const before = spotUnder(FULL_VIEW, 150, 180);
  const after = spotUnder(view, 150, 180);
  expect(after[0]).toBeCloseTo(before[0]);
  expect(after[1]).toBeCloseTo(before[1]);
});

test('a zoomed map follows the finger', () => {
  const zoomed = drag(FULL_VIEW, [180, 200], [180, 200], 2);
  const moved = drag(zoomed, [180, 200], [210, 170], 1);
  const before = spotUnder(zoomed, 180, 200);
  const after = spotUnder(moved, 210, 170);
  expect(after[0]).toBeCloseTo(before[0]);
  expect(after[1]).toBeCloseTo(before[1]);
});

test('the view stays inside the drawing and the zoom limits', () => {
  expect(drag(FULL_VIEW, [100, 100], [300, 300], 0.3)).toEqual(FULL_VIEW);
  const far = drag(FULL_VIEW, [180, 200], [-5000, 5000], 50);
  expect(far.zoom).toBe(MAX_ZOOM);
  expect(far.x).toBeCloseTo(340 - 340 / MAX_ZOOM);
  expect(far.y).toBe(0);
});

test.each([0, 1, 2, 3, 4, 5])(
  'floor %i draws its rooms and corridor from the drawing',
  async floor => {
    let map!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      map = ReactTestRenderer.create(
        <FloorPlanMap
          graph={graph as any}
          activeFloor={floor}
          currentNodeId="M402"
          routeNodeIds={['M402']}
          edgeOverrides={{}}
        />
      );
    });
    const shapes = (floorShapes as any)[floor] as { kind: string }[];
    const drawn = shapes.filter(s => s.kind === 'room' || s.kind === 'corridor');
    const paths = map.root.findAllByType(Path as any);
    expect(paths).toHaveLength(drawn.length);

    // Nothing may be drawn outside the picture
    for (const path of paths) {
      const points = path.props.d.slice(1, -1).split('L');
      for (const point of points) {
        const [x, y] = point.split(',').map(Number);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(340);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(445);
      }
    }
    await ReactTestRenderer.act(async () => map.unmount());
  }
);
