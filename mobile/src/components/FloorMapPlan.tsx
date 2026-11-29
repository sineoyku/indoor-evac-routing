import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, {
  Circle,
  G,
  Line,
  Polyline,
  Rect,
  Text as SvgText,
} from 'react-native-svg';
import {
  EdgeState,
  NetworkXGraph,
  NetworkXNode,
} from '../types/evacuation';

interface FloorPlanMapProps {
  graph: NetworkXGraph;
  activeFloor: number;
  currentNodeId: string;
  routeNodeIds: string[];
  edgeOverrides: Record<string, EdgeState>;
}

const SCALE_X = 7.4;
const SCALE_Y = 10.5;
const OFFSET_X = 14;
const OFFSET_Y = 20;

function toSvgX(x: number): number {
  return x * SCALE_X + OFFSET_X;
}

function toSvgY(y: number): number {
  return (19 - y) * SCALE_Y + OFFSET_Y;
}

export function FloorPlanMap({
  graph,
  activeFloor,
  currentNodeId,
  routeNodeIds,
  edgeOverrides,
}: FloorPlanMapProps) {
  const floorNodes = graph.nodes.filter((n) => n.floor === activeFloor);
  const nodeMap: Record<string, NetworkXNode> = {};
  floorNodes.forEach((n) => {
    nodeMap[n.id] = n;
  });

  const drawnPairs = new Set<string>();
  const floorEdges = graph.edges.filter((edge) => {
    const src = nodeMap[edge.source];
    const tgt = nodeMap[edge.target];
    if (!src || !tgt) {
      return false;
    }
    const pairKey = [edge.source, edge.target].sort().join('--');
    if (drawnPairs.has(pairKey)) {
      return false;
    }
    drawnPairs.add(pairKey);
    return true;
  });

  const stairNodes = floorNodes.filter((n) => n.type === 'stair');
  const roomNodes = floorNodes.filter((n) => n.type === 'room');
  const elevatorNodes = floorNodes.filter((n) => n.type === 'elevator');
  const currentNode = nodeMap[currentNodeId];

  const routePoints = routeNodeIds
    .map((id) => nodeMap[id])
    .filter((n): n is NetworkXNode => Boolean(n))
    .map((n) => `${toSvgX(n.x)},${toSvgY(n.y)}`)
    .join(' ');

  return (
    <View style={styles.container}>
      <Svg width="100%" height={225} viewBox="0 0 320 225">
        <Rect
          x={2}
          y={2}
          width={316}
          height={221}
          rx={10}
          fill="#F9FAFB"
          stroke="#E5E7EB"
          strokeWidth={1}
        />

        {floorEdges.map((edge) => {
          const src = nodeMap[edge.source];
          const tgt = nodeMap[edge.target];
          const forwardKey = `${edge.source}->${edge.target}`;
          const reverseKey = `${edge.target}->${edge.source}`;
          const effectiveState =
            edgeOverrides[forwardKey] ?? edgeOverrides[reverseKey] ?? edge.state;

          const isStaff = edge.access === 'staff_only';
          const isElevator = edge.type === 'elevator';

          let strokeColor = '#D1D5DB';
          let strokeWidth = edge.type === 'corridor' ? 7 : 3;
          let dashArray: string | undefined;

          if (effectiveState === 'blocked') {
            strokeColor = '#EF4444';
            dashArray = '4,3';
          } else if (effectiveState === 'uncertain') {
            strokeColor = '#F59E0B';
            dashArray = '5,3';
          } else if (isStaff || isElevator) {
            strokeColor = '#9CA3AF';
            dashArray = '2,3';
          }

          return (
            <Line
              key={`${edge.source}-${edge.target}`}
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

        {routePoints.length > 0 && (
          <Polyline
            points={routePoints}
            fill="none"
            stroke="#16A34A"
            strokeWidth={4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {roomNodes.map((room) => {
          const cx = toSvgX(room.x);
          const cy = toSvgY(room.y);
          const isCurrent = room.id === currentNodeId;
          return (
            <G key={room.id}>
              <Rect
                x={cx - 22}
                y={cy - 15}
                width={44}
                height={30}
                rx={6}
                fill={isCurrent ? '#111827' : '#FFFFFF'}
                stroke={isCurrent ? '#111827' : '#CBD5E1'}
                strokeWidth={1.2}
              />
              <SvgText
                x={cx}
                y={cy + 4}
                fontSize={10}
                fontWeight="700"
                fill={isCurrent ? '#FFFFFF' : '#334155'}
                textAnchor="middle">
                {room.id}
              </SvgText>
            </G>
          );
        })}

        {stairNodes.map((stair) => {
          const cx = toSvgX(stair.x);
          const cy = toSvgY(stair.y);
          const downEdge = graph.edges.find(
            (e) => e.source === stair.id && e.type === 'stair'
          );
          const key = downEdge ? `${downEdge.source}->${downEdge.target}` : '';
          const state = edgeOverrides[key] ?? downEdge?.state ?? 'normal';
          const isTarget = routeNodeIds.includes(stair.id);

          let fill = '#FFFFFF';
          let stroke = '#94A3B8';
          let textColor = '#334155';

          if (state === 'blocked') {
            fill = '#FEF2F2';
            stroke = '#DC2626';
            textColor = '#B91C1C';
          } else if (isTarget) {
            fill = '#F0FDF4';
            stroke = '#16A34A';
            textColor = '#15803D';
          }

          const shortName = stair.id.includes('small') ? 'WEST' : 'EAST';

          return (
            <G key={stair.id}>
              <Rect
                x={cx - 21}
                y={cy - 14}
                width={42}
                height={28}
                rx={6}
                fill={fill}
                stroke={stroke}
                strokeWidth={1.5}
              />
              <SvgText
                x={cx}
                y={cy - 1}
                fontSize={8}
                fontWeight="700"
                fill={textColor}
                textAnchor="middle">
                {shortName}
              </SvgText>
              <SvgText
                x={cx}
                y={cy + 9}
                fontSize={7}
                fontWeight="600"
                fill={textColor}
                textAnchor="middle">
                STAIR
              </SvgText>
            </G>
          );
        })}

        {elevatorNodes.map((elev) => {
          const cx = toSvgX(elev.x);
          const cy = toSvgY(elev.y);
          return (
            <G key={elev.id}>
              <Rect
                x={cx - 18}
                y={cy - 11}
                width={36}
                height={22}
                rx={4}
                fill="#F3F4F6"
                stroke="#9CA3AF"
                strokeDasharray="2,2"
                strokeWidth={1}
              />
              <SvgText
                x={cx}
                y={cy + 3}
                fontSize={7.5}
                fontWeight="600"
                fill="#6B7280"
                textAnchor="middle">
                ELEV
              </SvgText>
            </G>
          );
        })}

        {currentNode && (
          <G>
            <Circle
              cx={toSvgX(currentNode.x)}
              cy={toSvgY(currentNode.y) + 21}
              r={4.5}
              fill="#EA580C"
              stroke="#FFFFFF"
              strokeWidth={1.5}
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
    borderRadius: 10,
    overflow: 'hidden',
  },
});