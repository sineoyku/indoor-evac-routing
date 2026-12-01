import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, {
  Circle,
  G,
  Line,
  Rect,
  Text as SvgText,
} from 'react-native-svg';
import { EdgeState, NetworkXGraph } from '../types/evacuation';

interface FloorPlanMapProps {
  graph: NetworkXGraph;
  activeFloor: number;
  currentNodeId: string;
  routeNodeIds: string[];
  edgeOverrides: Record<string, EdgeState>;
}

interface RoomGeometry {
  id: string;
  label: string;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  doorX?: number;
  doorY?: number;
  kind: 'room' | 'stair' | 'elevator';
}

const ARCHITECTURAL_ROOMS: RoomGeometry[] = [
  {
    id: 'S_small_F1',
    label: 'WEST\nSTAIR',
    x1: 0.5,
    x2: 5.5,
    y1: 11.5,
    y2: 19.2,
    kind: 'stair',
  },
  {
    id: 'M103',
    label: 'M103',
    x1: 6.0,
    x2: 16.0,
    y1: 11.0,
    y2: 19.2,
    doorX: 11.0,
    doorY: 11.0,
    kind: 'room',
  },
  {
    id: 'M102',
    label: 'M102',
    x1: 16.0,
    x2: 26.0,
    y1: 11.0,
    y2: 19.2,
    doorX: 21.5,
    doorY: 11.0,
    kind: 'room',
  },
  {
    id: 'M101',
    label: 'M101',
    x1: 26.0,
    x2: 34.0,
    y1: 11.0,
    y2: 19.2,
    doorX: 30.0,
    doorY: 11.0,
    kind: 'room',
  },
  {
    id: 'S_big_F1',
    label: 'EAST\nSTAIR',
    x1: 34.5,
    x2: 39.5,
    y1: 11.5,
    y2: 19.2,
    kind: 'stair',
  },
  {
    id: 'M104',
    label: 'M104',
    x1: 6.0,
    x2: 18.2,
    y1: 0.8,
    y2: 9.0,
    doorX: 12.0,
    doorY: 9.0,
    kind: 'room',
  },
  {
    id: 'M105',
    label: 'M105',
    x1: 21.8,
    x2: 33.5,
    y1: 0.8,
    y2: 9.0,
    doorX: 27.5,
    doorY: 9.0,
    kind: 'room',
  },
  {
    id: 'Elev_F1',
    label: 'ELEV',
    x1: 34.5,
    x2: 39.5,
    y1: 4.5,
    y2: 8.8,
    kind: 'elevator',
  },
];

const VIEW_WIDTH = 340;
const VIEW_HEIGHT = 210;
const SCALE_X = 8.1;
const SCALE_Y = 9.4;
const OFFSET_X = 8;
const OFFSET_Y = 192;

function toSvgX(x: number): number {
  return OFFSET_X + x * SCALE_X;
}

function toSvgY(y: number): number {
  return OFFSET_Y - y * SCALE_Y;
}

export function FloorPlanMap({
  graph,
  activeFloor,
  currentNodeId,
  routeNodeIds,
  edgeOverrides,
}: FloorPlanMapProps) {
  const nodeMap = useMemo(() => {
    const map = new Map<string, { x: number; y: number; floor: number }>();
    graph.nodes.forEach((n) => {
      map.set(n.id, { x: n.x, y: n.y, floor: n.floor });
    });
    return map;
  }, [graph]);

  const routeEdgeSet = useMemo(() => {
    const set = new Set<string>();
    for (let i = 0; i < routeNodeIds.length - 1; i++) {
      set.add(`${routeNodeIds[i]}->${routeNodeIds[i + 1]}`);
      set.add(`${routeNodeIds[i + 1]}->${routeNodeIds[i]}`);
    }
    return set;
  }, [routeNodeIds]);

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

  const activeNode = nodeMap.get(currentNodeId);

  return (
    <View style={styles.container}>
      <Svg
        width="100%"
        height={216}
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}>
        <Rect
          x={toSvgX(0)}
          y={toSvgY(19.6)}
          width={40 * SCALE_X}
          height={19.2 * SCALE_Y}
          rx={6}
          fill="#F8FAFC"
          stroke="#CBD5E1"
          strokeWidth={1.6}
        />

        <Rect
          x={toSvgX(0.5)}
          y={toSvgY(11.0)}
          width={39.0 * SCALE_X}
          height={2.0 * SCALE_Y}
          fill="#EEF2F6"
        />

        <Rect
          x={toSvgX(18.6)}
          y={toSvgY(9.0)}
          width={2.8 * SCALE_X}
          height={8.4 * SCALE_Y}
          fill="#EEF2F6"
        />

        {ARCHITECTURAL_ROOMS.map((room) => {
          const left = toSvgX(room.x1);
          const top = toSvgY(room.y2);
          const width = (room.x2 - room.x1) * SCALE_X;
          const height = (room.y2 - room.y1) * SCALE_Y;
          const isCurrent = room.id === currentNodeId;
          const isTargetStair =
            room.kind === 'stair' && routeNodeIds.includes(room.id);

          const edgeKeyBlocked =
            room.id === 'S_small_F1'
              ? edgeOverrides['S_small_F1->S_small_F0'] === 'blocked'
              : room.id === 'S_big_F1'
                ? edgeOverrides['S_big_F1->S_big_F0'] === 'blocked'
                : false;

          let fill = '#FFFFFF';
          let stroke = '#94A3B8';
          let textColor = '#334155';

          if (isCurrent) {
            fill = '#111827';
            stroke = '#111827';
            textColor = '#FFFFFF';
          } else if (edgeKeyBlocked) {
            fill = '#FEF2F2';
            stroke = '#EF4444';
            textColor = '#B91C1C';
          } else if (isTargetStair) {
            fill = '#F0FDF4';
            stroke = '#16A34A';
            textColor = '#15803D';
          } else if (room.kind === 'elevator') {
            fill = '#F1F5F9';
            stroke = '#94A3B8';
            textColor = '#64748B';
          }

          const lines = room.label.split('\n');
          const centerX = left + width / 2;
          const centerY = top + height / 2;

          return (
            <G key={room.id}>
              <Rect
                x={left}
                y={top}
                width={width}
                height={height}
                rx={4}
                fill={fill}
                stroke={stroke}
                strokeWidth={isCurrent || isTargetStair || edgeKeyBlocked ? 1.8 : 1.2}
                strokeDasharray={room.kind === 'elevator' ? '3,3' : undefined}
              />

              {room.kind === 'stair' &&
                [0.25, 0.42, 0.58, 0.75].map((ratio, idx) => (
                  <Line
                    key={idx}
                    x1={left + 4}
                    y1={top + height * ratio}
                    x2={left + width - 4}
                    y2={top + height * ratio}
                    stroke={stroke}
                    strokeOpacity={0.28}
                    strokeWidth={1}
                  />
                ))}

              {room.doorX !== undefined && room.doorY !== undefined && (
                <Line
                  x1={toSvgX(room.doorX - 0.85)}
                  y1={toSvgY(room.doorY)}
                  x2={toSvgX(room.doorX + 0.85)}
                  y2={toSvgY(room.doorY)}
                  stroke={isCurrent ? '#22C55E' : '#EEF2F6'}
                  strokeWidth={3}
                />
              )}

              {lines.map((line, index) => (
                <SvgText
                  key={index}
                  x={centerX}
                  y={
                    centerY +
                    (index - (lines.length - 1) / 2) * 10 +
                    3
                  }
                  fontSize={room.kind === 'room' ? 10 : 8}
                  fontWeight="700"
                  fill={textColor}
                  textAnchor="middle">
                  {line}
                </SvgText>
              ))}
            </G>
          );
        })}

        {floorEdges.map((edge, idx) => {
          const src = nodeMap.get(edge.source)!;
          const tgt = nodeMap.get(edge.target)!;
          const overrideState =
            edgeOverrides[`${edge.source}->${edge.target}`] ||
            edgeOverrides[`${edge.target}->${edge.source}`] ||
            edge.state;
          const isOnRoute = routeEdgeSet.has(`${edge.source}->${edge.target}`);

          let strokeColor = '#CBD5E1';
          let strokeWidth = 2.2;
          let dashArray: string | undefined;

          if (overrideState === 'blocked') {
            strokeColor = '#EF4444';
            strokeWidth = 3.2;
          } else if (isOnRoute) {
            strokeColor = '#16A34A';
            strokeWidth = 3.8;
          } else if (overrideState === 'uncertain') {
            strokeColor = '#F59E0B';
            strokeWidth = 3.2;
          } else if (edge.type === 'elevator' || edge.access === 'staff_only') {
            strokeColor = '#94A3B8';
            strokeWidth = 1.6;
            dashArray = '3,3';
          }

          return (
            <Line
              key={idx}
              x1={toSvgX(src.x)}
              y1={toSvgY(src.y)}
              x2={toSvgX(tgt.x)}
              y2={toSvgY(tgt.y)}
              stroke={strokeColor}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={dashArray}
            />
          );
        })}

        <SvgText
          x={toSvgX(20)}
          y={toSvgY(0.35)}
          fontSize={7.5}
          fontWeight="700"
          fill="#64748B"
          textAnchor="middle">
          STAFF EXIT (LOCKED)
        </SvgText>

        {activeNode && (
          <G>
            <Circle
              cx={toSvgX(activeNode.x)}
              cy={toSvgY(activeNode.y)}
              r={5.5}
              fill="#F97316"
              fillOpacity={0.28}
            />
            <Circle
              cx={toSvgX(activeNode.x)}
              cy={toSvgY(activeNode.y)}
              r={3.2}
              fill="#F97316"
              stroke="#FFFFFF"
              strokeWidth={1.2}
            />
          </G>
        )}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 12,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 4,
  },
});