import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  Circle,
  G,
  Line,
  Path,
  Rect,
  Text as SvgText,
} from 'react-native-svg';
import floorShapes from '../data/floorShapes.json';
import { EdgeState, NetworkXGraph, NetworkXNode } from '../types/evacuation';
import { ZoomableSvg } from './ZoomableSvg';

/** Outline of a room, corridor, stair, lift or exit, in metres like the graph */
interface FloorShape {
  kind: string;
  id?: string;
  ring: number[][];
}

const FLOOR_SHAPES = floorShapes as Record<string, FloorShape[]>;

interface FloorPlanMapProps {
  graph: NetworkXGraph;
  activeFloor: number;
  currentNodeId: string;
  routeNodeIds: string[];
  edgeOverrides: Record<string, EdgeState>;
  onMoveMap?: (moving: boolean) => void;
}

const VIEW_WIDTH = 340;
const VIEW_HEIGHT = 445;
const DRAWING = { width: VIEW_WIDTH, height: VIEW_HEIGHT };
const PAD_X = 14;
const PAD_TOP = 20;
const PAD_BOTTOM = 12;
// Exits are drawn at least this large, so their label stays readable
const MIN_EXIT_WIDTH = 48;
const MIN_EXIT_HEIGHT = 26;

function extentOf(points: number[][]) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

// One scale for every floor and both directions, so shapes keep their proportions
const BUILDING = extentOf(
  Object.values(FLOOR_SHAPES).flatMap(shapes => shapes.flatMap(s => s.ring))
);
const SCALE = Math.min(
  (VIEW_WIDTH - PAD_X * 2) / (BUILDING.maxX - BUILDING.minX),
  (VIEW_HEIGHT - PAD_TOP - PAD_BOTTOM) / (BUILDING.maxY - BUILDING.minY)
);

/** Where the line from outside the box towards its center meets the box edge. */
function pointOnBoxEdge(
  from: { x: number; y: number },
  box: { centerX: number; centerY: number; width: number; height: number }
): { x: number; y: number } {
  const dx = from.x - box.centerX;
  const dy = from.y - box.centerY;
  const reach = Math.max(
    Math.abs(dx) / (box.width / 2),
    Math.abs(dy) / (box.height / 2)
  );
  return reach <= 1
    ? from
    : { x: box.centerX + dx / reach, y: box.centerY + dy / reach };
}

function getShortDisplayLines(node: NetworkXNode): string[] {
  if (node.type === 'stair') {
    if (node.id.startsWith('S_north')) {
      return ['NORTH', 'STAIR'];
    }
    if (node.id.startsWith('S_south')) {
      return ['SOUTH', 'STAIR'];
    }
    return ['STAIR', `F${node.floor}`];
  }
  if (node.type === 'elevator') {
    return ['ELEV'];
  }
  if (node.type === 'exit') {
    if (node.id === 'EXIT_MAIN') {
      return ['MAIN', 'EXIT'];
    }
    if (node.id === 'EXIT_NORTH') {
      return ['NORTH', 'EXIT'];
    }
    if (node.id === 'EXIT_SOUTH') {
      return ['SOUTH', 'EXIT'];
    }
    return [node.id.replace('_', ' ')];
  }
  if (node.id === 'M01') {
    return ['M01', 'AMPHI'];
  }
  return [node.id];
}

export function FloorPlanMap({
  graph,
  activeFloor,
  currentNodeId,
  routeNodeIds,
  edgeOverrides,
  onMoveMap,
}: FloorPlanMapProps) {
  const nodeMap = useMemo(() => {
    const map = new Map<string, NetworkXNode>();
    graph.nodes.forEach((n) => {
      map.set(n.id, n);
    });
    return map;
  }, [graph]);

  const shapes = useMemo(
    () => FLOOR_SHAPES[String(activeFloor)] ?? [],
    [activeFloor]
  );

  // x runs west to east, y south to north. Each floor is centered across the
  // map, because only the ground floor reaches out to the main entrance.
  const centerWorldX = useMemo(() => {
    const extent = shapes.length
      ? extentOf(shapes.flatMap((s) => s.ring))
      : BUILDING;
    return (extent.minX + extent.maxX) / 2;
  }, [shapes]);

  const toSvgX = (worldX: number) =>
    VIEW_WIDTH / 2 + (worldX - centerWorldX) * SCALE;
  const toSvgY = (worldY: number) =>
    PAD_TOP + (BUILDING.maxY - worldY) * SCALE;
  const toPath = (ring: number[][]) =>
    `M${ring
      .map(([x, y]) => `${toSvgX(x).toFixed(1)},${toSvgY(y).toFixed(1)}`)
      .join('L')}Z`;

  const ringByNodeId = useMemo(
    () => new Map(shapes.map((s) => [s.id, s.ring])),
    [shapes]
  );

  const routeNodeSet = useMemo(() => new Set(routeNodeIds), [routeNodeIds]);

  const routeEdgeSet = useMemo(() => {
    const set = new Set<string>();
    for (let i = 0; i < routeNodeIds.length - 1; i++) {
      set.add(`${routeNodeIds[i]}->${routeNodeIds[i + 1]}`);
      set.add(`${routeNodeIds[i + 1]}->${routeNodeIds[i]}`);
    }
    return set;
  }, [routeNodeIds]);

  const floorNodes = useMemo(
    () => graph.nodes.filter((n) => n.floor === activeFloor),
    [graph, activeFloor]
  );

  const boxedNodes = useMemo(
    () =>
      floorNodes.filter(
        (n) =>
          n.box &&
          n.box.length === 4 &&
          (n.type === 'room' ||
            n.type === 'stair' ||
            n.type === 'elevator' ||
            n.type === 'exit')
      ),
    [floorNodes]
  );

  const doorNodes = useMemo(
    () => floorNodes.filter((n) => n.type === 'door'),
    [floorNodes]
  );

  // Deduplicated same-floor edges
  const floorEdges = useMemo(() => {
    const seen = new Set<string>();
    return graph.edges.filter((edge) => {
      const src = nodeMap.get(edge.source);
      const tgt = nodeMap.get(edge.target);
      if (!src || !tgt) {
        return false;
      }
      if (src.floor !== activeFloor || tgt.floor !== activeFloor) {
        return false;
      }
      const pairKey = [edge.source, edge.target].sort().join('--');
      if (seen.has(pairKey)) {
        return false;
      }
      seen.add(pairKey);
      return true;
    });
  }, [graph, nodeMap, activeFloor]);

  // Determine vertical stair hazard status (blocked/uncertain) for stairs on activeFloor
  const stairStatusMap = useMemo(() => {
    const map = new Map<string, EdgeState>();
    graph.edges.forEach((edge) => {
      if (edge.type !== 'stair') {
        return;
      }
      const src = nodeMap.get(edge.source);
      const tgt = nodeMap.get(edge.target);
      if (!src || !tgt) {
        return;
      }
      // Check downward stair flight leaving activeFloor (or any connected stair edge on F0)
      const isRelevant =
        (src.floor === activeFloor && tgt.floor === activeFloor - 1) ||
        (activeFloor === 0 &&
          ((src.floor === 1 && tgt.floor === 0) ||
            (src.floor === 0 && tgt.floor === 1)));
      if (!isRelevant) {
        return;
      }
      const st =
        edgeOverrides[`${edge.source}->${edge.target}`] ??
        edgeOverrides[`${edge.target}->${edge.source}`] ??
        edge.state;
      const stairId = src.floor === activeFloor ? src.id : tgt.id;
      const existing = map.get(stairId);
      if (st === 'blocked' || (st === 'uncertain' && existing !== 'blocked')) {
        map.set(stairId, st);
      } else if (!existing) {
        map.set(stairId, st);
      }
    });
    return map;
  }, [graph, nodeMap, activeFloor, edgeOverrides]);

  // Check if route transitions down/out via a stair on this floor
  const stairTransitionHint = useMemo(() => {
    const hints = new Map<string, string>();
    for (let i = 0; i < routeNodeIds.length - 1; i++) {
      const u = nodeMap.get(routeNodeIds[i]);
      const v = nodeMap.get(routeNodeIds[i + 1]);
      if (!u || !v) {
        continue;
      }
      if (
        u.floor === activeFloor &&
        v.floor !== activeFloor &&
        u.type === 'stair'
      ) {
        hints.set(
          u.id,
          v.floor < u.floor ? `↓ F${v.floor}` : `↑ F${v.floor}`
        );
      } else if (
        v.floor === activeFloor &&
        u.floor !== activeFloor &&
        v.type === 'stair'
      ) {
        hints.set(v.id, `FROM F${u.floor}`);
      }
    }
    return hints;
  }, [routeNodeIds, nodeMap, activeFloor]);

  const activeNode = nodeMap.get(currentNodeId);
  const showUserMarker = activeNode && activeNode.floor === activeFloor;

  const boxedNodeVisuals = boxedNodes.map((node) => {
    const [x1, y1, x2, y2] = node.box!;
    let left = toSvgX(x1);
    let top = toSvgY(y2);
    let width = (x2 - x1) * SCALE;
    let height = (y2 - y1) * SCALE;
    if (node.type === 'exit') {
      const grownWidth = Math.max(width, MIN_EXIT_WIDTH);
      const grownHeight = Math.max(height, MIN_EXIT_HEIGHT);
      // Grow around the center, but stay inside the drawing
      left = Math.min(
        left - (grownWidth - width) / 2,
        VIEW_WIDTH - PAD_X - grownWidth
      );
      top = Math.min(
        top - (grownHeight - height) / 2,
        VIEW_HEIGHT - PAD_BOTTOM - grownHeight
      );
      width = grownWidth;
      height = grownHeight;
    }
    const centerX = left + width / 2;
    const centerY = top + height / 2;

    const isCurrent = node.id === currentNodeId;
    const isOnRoute = routeNodeSet.has(node.id);
    const stairState =
      node.type === 'stair' ? stairStatusMap.get(node.id) : undefined;
    const transitionBadge = stairTransitionHint.get(node.id);

    let fill = '#FFFFFF';
    let stroke = '#94A3B8';
    let textColor = '#334155';
    let strokeWidth = 1.2;

    if (isCurrent) {
      fill = '#111827';
      stroke = '#111827';
      textColor = '#FFFFFF';
      strokeWidth = 2;
    } else if (node.type === 'stair' && stairState === 'blocked') {
      fill = '#FEF2F2';
      stroke = '#EF4444';
      textColor = '#B91C1C';
      strokeWidth = 2;
    } else if (node.type === 'stair' && stairState === 'uncertain') {
      fill = '#FFFBEB';
      stroke = '#F59E0B';
      textColor = '#B45309';
      strokeWidth = 1.8;
    } else if (node.type === 'exit') {
      fill = isOnRoute ? '#DCFCE7' : '#F0FDF4';
      stroke = isOnRoute ? '#15803D' : '#22C55E';
      textColor = '#15803D';
      strokeWidth = isOnRoute ? 2.2 : 1.5;
    } else if (node.type === 'stair' && isOnRoute) {
      fill = '#F0FDF4';
      stroke = '#16A34A';
      textColor = '#15803D';
      strokeWidth = 2;
    } else if (node.type === 'elevator') {
      fill = '#F1F5F9';
      stroke = '#94A3B8';
      textColor = '#64748B';
    }

    const lines = getShortDisplayLines(node);
    const showCapacity =
      node.type === 'room' &&
      node.capacity !== undefined &&
      width >= 50 &&
      height >= 44;

    const fontSize =
      node.type === 'room'
        ? height < 56
          ? 10.5
          : 11.5
        : node.type === 'exit'
          ? height < 30
            ? 7.5
            : width < 64
              ? 8.5
              : 9.5
          : node.type === 'elevator'
            ? 8.5
            : 9;
    const lineSpacing =
      node.type === 'exit' && height < 30
        ? 8.8
        : Math.max(9.5, fontSize + 2);
    const labelYOffset = transitionBadge ? -4 : showCapacity ? -3 : 3;

    return {
      node,
      left,
      top,
      width,
      height,
      centerX,
      centerY,
      isCurrent,
      stairState,
      transitionBadge,
      fill,
      stroke,
      textColor,
      strokeWidth,
      lines,
      showCapacity,
      fontSize,
      lineSpacing,
      labelYOffset,
    };
  });

  const getUserMarkerPosition = () => {
    if (!showUserMarker || !activeNode) {
      return null;
    }
    if (activeNode.box && activeNode.box.length === 4) {
      const boxRight = toSvgX(activeNode.box[2]);
      const boxTop = toSvgY(activeNode.box[3]);
      return {
        cx: boxRight - 10,
        cy: boxTop + 10,
      };
    }
    return {
      cx: toSvgX(activeNode.x),
      cy: toSvgY(activeNode.y),
    };
  };
  const userMarkerPosition = getUserMarkerPosition();

  return (
    <View style={styles.container}>
      {/* A new floor starts with the full map */}
      <ZoomableSvg
        key={activeFloor}
        drawing={DRAWING}
        height={400}
        onMoveMap={onMoveMap}>
        {/* LAYER 1: Corridor and lobby, then rooms, stairs, lift and exits (no text) */}
        {shapes
          .filter((shape) => shape.kind === 'corridor')
          .map((shape, idx) => (
            <Path
              key={`corridor-${idx}`}
              d={toPath(shape.ring)}
              fill="#E8EDF3"
              stroke="#CBD5E1"
              strokeWidth={1.2}
              strokeLinejoin="round"
            />
          ))}

        {boxedNodeVisuals.map(
          ({ node, left, top, width, height, fill, stroke, strokeWidth }) => (
            <G key={`box-${node.id}`}>
              {node.type === 'room' && ringByNodeId.has(node.id) ? (
                <Path
                  d={toPath(ringByNodeId.get(node.id)!)}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeLinejoin="round"
                />
              ) : (
                <Rect
                  x={left}
                  y={top}
                  width={width}
                  height={height}
                  rx={4}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeDasharray={node.type === 'elevator' ? '3,3' : undefined}
                />
              )}

              {node.type === 'stair' &&
                [0.24, 0.42, 0.58, 0.76].map((ratio, idx) => (
                  <Line
                    key={idx}
                    x1={left + 5}
                    y1={top + height * ratio}
                    x2={left + width - 5}
                    y2={top + height * ratio}
                    stroke={stroke}
                    strokeOpacity={0.25}
                    strokeWidth={1}
                  />
                ))}

              {node.type === 'elevator' && (
                <>
                  <Line
                    x1={left + 3}
                    y1={top + 3}
                    x2={left + width - 3}
                    y2={top + height - 3}
                    stroke="#CBD5E1"
                    strokeWidth={0.9}
                  />
                  <Line
                    x1={left + width - 3}
                    y1={top + 3}
                    x2={left + 3}
                    y2={top + height - 3}
                    stroke="#CBD5E1"
                    strokeWidth={0.9}
                  />
                </>
              )}
            </G>
          )
        )}

        {/* LAYER 2: Navigation graph edges (gray/green/amber/red) + doorway markers */}
        {floorEdges.map((edge, idx) => {
          const src = nodeMap.get(edge.source)!;
          const tgt = nodeMap.get(edge.target)!;
          const overrideState =
            edgeOverrides[`${edge.source}->${edge.target}`] ??
            edgeOverrides[`${edge.target}->${edge.source}`] ??
            edge.state;
          const isOnRoute = routeEdgeSet.has(`${edge.source}->${edge.target}`);

          let start = { x: toSvgX(src.x), y: toSvgY(src.y) };
          let end = { x: toSvgX(tgt.x), y: toSvgY(tgt.y) };
          const exitBox = boxedNodeVisuals.find(
            ({ node }) =>
              node.type === 'exit' && (node.id === src.id || node.id === tgt.id)
          );
          if (exitBox?.node.id === src.id) {
            start = pointOnBoxEdge(end, exitBox);
          } else if (exitBox) {
            end = pointOnBoxEdge(start, exitBox);
          }

          let strokeColor = '#CBD5E1';
          let strokeWidth = 2.0;
          let dashArray: string | undefined;

          if (overrideState === 'blocked') {
            strokeColor = '#EF4444';
            strokeWidth = 3.6;
          } else if (isOnRoute && overrideState === 'uncertain') {
            strokeColor = '#F59E0B';
            strokeWidth = 4.0;
            dashArray = '6,4';
          } else if (isOnRoute) {
            strokeColor = '#16A34A';
            strokeWidth = 4.0;
          } else if (overrideState === 'uncertain') {
            strokeColor = '#F59E0B';
            strokeWidth = 3.2;
          } else if (edge.type === 'elevator' || edge.access === 'staff_only') {
            strokeColor = '#94A3B8';
            strokeWidth = 1.5;
            dashArray = '3,3';
          }

          return (
            <Line
              key={idx}
              x1={start.x}
              y1={start.y}
              x2={end.x}
              y2={end.y}
              stroke={strokeColor}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={dashArray}
            />
          );
        })}

        {doorNodes.map((door) => {
          const isDoorOnRoute = routeNodeSet.has(door.id);
          return (
            <Rect
              key={door.id}
              x={toSvgX(door.x) - 2.5}
              y={toSvgY(door.y) - 5}
              width={5}
              height={10}
              rx={1.5}
              fill={isDoorOnRoute ? '#22C55E' : '#CBD5E1'}
            />
          );
        })}

        {/* LAYER 3: Compass, Ground Atrium label, and all boxed node text labels above route edges */}
        <SvgText
          x={VIEW_WIDTH - PAD_X}
          y={13}
          fontSize={9}
          fontWeight="800"
          fill="#94A3B8"
          textAnchor="end">
          N ↑
        </SvgText>

        {activeFloor === 0 && (
          <SvgText
            x={toSvgX(19.5)}
            y={toSvgY(30.5)}
            fontSize={8.5}
            fontWeight="700"
            fill="#94A3B8"
            textAnchor="middle">
            GROUND ATRIUM
          </SvgText>
        )}

        {boxedNodeVisuals.map(
          ({
            node,
            top,
            height,
            centerX,
            centerY,
            isCurrent,
            stairState,
            transitionBadge,
            textColor,
            lines,
            showCapacity,
            fontSize,
            lineSpacing,
            labelYOffset,
          }) => (
            <G key={`label-${node.id}`}>
              {lines.map((line, index) => (
                <SvgText
                  key={index}
                  x={centerX}
                  y={
                    centerY +
                    (index - (lines.length - 1) / 2) * lineSpacing +
                    labelYOffset
                  }
                  fontSize={fontSize}
                  fontWeight="700"
                  fill={textColor}
                  textAnchor="middle">
                  {line}
                </SvgText>
              ))}

              {showCapacity && (
                <SvgText
                  x={centerX}
                  y={centerY + (lines.length * lineSpacing) / 2 + 5}
                  fontSize={height < 56 ? 8 : 8.5}
                  fontWeight="600"
                  fill={isCurrent ? '#D1D5DB' : '#64748B'}
                  textAnchor="middle">
                  {`Cap ${node.capacity}`}
                </SvgText>
              )}

              {transitionBadge && (
                <SvgText
                  x={centerX}
                  y={top + height - 5}
                  fontSize={7.8}
                  fontWeight="800"
                  fill={stairState === 'blocked' ? '#B91C1C' : '#15803D'}
                  textAnchor="middle">
                  {transitionBadge}
                </SvgText>
              )}
            </G>
          )
        )}

        {/* LAYER 4: Active User Location Marker (top-right inside corner for boxed rooms, corridor point otherwise) */}
        {userMarkerPosition && (
          <G>
            <Circle
              cx={userMarkerPosition.cx}
              cy={userMarkerPosition.cy}
              r={8}
              fill="#F97316"
              fillOpacity={0.28}
            />
            <Circle
              cx={userMarkerPosition.cx}
              cy={userMarkerPosition.cy}
              r={4.2}
              fill="#F97316"
              stroke="#FFFFFF"
              strokeWidth={1.5}
            />
          </G>
        )}
      </ZoomableSvg>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 10,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 4,
  },
});
