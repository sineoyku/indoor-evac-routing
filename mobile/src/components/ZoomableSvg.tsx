import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  GestureResponderEvent,
  PanResponder,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Svg from 'react-native-svg';
import {
  FULL_VIEW,
  MapSize,
  MapView,
  Point,
  dragView,
  isZoomed,
  touchCenter,
  touchDistance,
} from '../utils/mapZoom';

interface ZoomableSvgProps {
  /** Size of the drawing in its own units */
  drawing: MapSize;
  height: number;
  /** True while fingers move the map, so the screens around it must not scroll */
  onMoveMap?: (moving: boolean) => void;
  children: React.ReactNode;
}

interface GestureStart {
  view: MapView;
  center: Point;
  distance: number;
  fingers: number;
}

/** An SVG that zooms with two fingers and, once zoomed in, moves with one. */
export function ZoomableSvg({
  drawing,
  height,
  onMoveMap,
  children,
}: ZoomableSvgProps) {
  const [view, setView] = useState<MapView>(FULL_VIEW);
  const viewRef = useRef(view);
  const screenRef = useRef<MapSize>({ width: 0, height });
  const startRef = useRef<GestureStart | null>(null);
  const onMoveMapRef = useRef(onMoveMap);
  onMoveMapRef.current = onMoveMap;

  const showView = (next: MapView) => {
    viewRef.current = next;
    setView(next);
  };

  // Changing floors or tabs mid-gesture must not leave the page locked
  useEffect(() => () => onMoveMapRef.current?.(false), []);

  const panResponder = useMemo(() => {
    const movesMap = (event: GestureResponderEvent) =>
      event.nativeEvent.touches.length >= 2 || isZoomed(viewRef.current);

    const begin = (event: GestureResponderEvent) => {
      const touches = event.nativeEvent.touches;
      startRef.current = {
        view: viewRef.current,
        center: touchCenter(touches),
        distance: touchDistance(touches),
        fingers: touches.length,
      };
    };
    const end = () => {
      startRef.current = null;
    };

    return PanResponder.create({
      onStartShouldSetPanResponder: movesMap,
      onMoveShouldSetPanResponder: movesMap,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: begin,
      onPanResponderMove: event => {
        const touches = event.nativeEvent.touches;
        const start = startRef.current;
        if (!start || start.fingers !== touches.length) {
          // A finger was added or lifted: continue from here without a jump
          begin(event);
          return;
        }
        const scale =
          start.distance > 0 ? touchDistance(touches) / start.distance : 1;
        showView(
          dragView(
            start.view,
            start.center,
            touchCenter(touches),
            scale,
            drawing,
            screenRef.current
          )
        );
      },
      onPanResponderRelease: end,
      onPanResponderTerminate: end,
    });
  }, [drawing]);

  const lockPage = (event: GestureResponderEvent) => {
    const fingers = event.nativeEvent.touches.length;
    onMoveMap?.(fingers >= 2 || (fingers === 1 && isZoomed(viewRef.current)));
  };

  return (
    <View>
      <View
        testID="floor-map"
        onLayout={event => {
          screenRef.current = event.nativeEvent.layout;
        }}
        onTouchStart={lockPage}
        onTouchEnd={lockPage}
        onTouchCancel={() => onMoveMap?.(false)}
        {...panResponder.panHandlers}>
        {/* No touches on the shapes, so finger positions are relative to the map */}
        <View pointerEvents="none">
          <Svg
            width="100%"
            height={height}
            viewBox={`${view.x} ${view.y} ${drawing.width / view.zoom} ${
              drawing.height / view.zoom
            }`}>
            {children}
          </Svg>
        </View>
      </View>

      {isZoomed(view) && (
        <TouchableOpacity
          style={styles.resetButton}
          onPress={() => showView(FULL_VIEW)}
          accessibilityRole="button"
          activeOpacity={0.8}>
          <Text style={styles.resetText}>Show Full Map</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  resetButton: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: '#111827',
  },
  resetText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
});
