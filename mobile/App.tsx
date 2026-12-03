import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { computeReverseDijkstra } from './src/algorithms/reverseDijkstra';
import { DRAWER_WIDTH, SideDrawer } from './src/components/SideDrawer';
import floor1Data from './src/data/floor1Graph.json';
import { BleTestScreen } from './src/screens/BleTestScreen';
import { ReportScreen } from './src/screens/ReportScreen';
import { RouteScreen } from './src/screens/RouteScreen';
import { ShakingScreen } from './src/screens/ShakingScreen';
import {
  requestBlePermissions,
  resolveUserLocation,
} from './src/services/bleLocalizationService';
import { checkNearbyEarthquake } from './src/services/earthquakeService';
import {
  EdgeState,
  NetworkXGraph,
  ReportablePassage,
} from './src/types/evacuation';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

const GRAPH = floor1Data as NetworkXGraph;

const INITIAL_PASSAGES: ReportablePassage[] = [
  {
    id: 'stair_east',
    title: 'East Staircase (Main)',
    subtitle: 'Floor 1 → Ground Exit E • Beacon B4',
    edgePairs: [
      ['S_big_F1', 'S_big_F0'],
      ['S_big_F0', 'S_big_F1'],
    ],
    state: 'normal',
  },
  {
    id: 'corridor_c7_c8',
    title: 'East Corridor Segment (c7–c8)',
    subtitle: 'Near Room M101 • Beacon B3',
    edgePairs: [
      ['c7', 'c8'],
      ['c8', 'c7'],
    ],
    state: 'uncertain',
  },
  {
    id: 'stair_west',
    title: 'West Staircase (Small)',
    subtitle: 'Floor 1 → Ground Exit W • Beacon B1',
    edgePairs: [
      ['S_small_F1', 'S_small_F0'],
      ['S_small_F0', 'S_small_F1'],
    ],
    state: 'blocked',
  },
  {
    id: 'corridor_c3_c4',
    title: 'Central Main Corridor (c3–c4)',
    subtitle: 'Between M104 and Central Junction',
    edgePairs: [
      ['c3', 'c4'],
      ['c4', 'c3'],
    ],
    state: 'normal',
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<number>(0);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [isOffline, setIsOffline] = useState<boolean>(false);
  const [isShakingPhase, setIsShakingPhase] = useState<boolean>(false);
  const [currentRoomId, setCurrentRoomId] = useState<string>('M103');
  const [passages, setPassages] =
    useState<ReportablePassage[]>(INITIAL_PASSAGES);
  const [seismicStatusText, setSeismicStatusText] =
    useState<string>('USGS Feed Active');
  const [lastTriggeredEventId, setLastTriggeredEventId] = useState<
    string | null
  >(null);

  const drawerAnim = useRef(new Animated.Value(-DRAWER_WIDTH)).current;
  const pagerRef = useRef<React.ElementRef<typeof ScrollView>>(null);

  useEffect(() => {
    let isMounted = true;

    const runBleCycle = async () => {
      if (activeTab === 2) {
        return;
      }
      const hasPermission = await requestBlePermissions();
      if (!hasPermission || !isMounted) {
        return;
      }
      const loc = await resolveUserLocation(isOffline, currentRoomId);
      if (!isMounted) {
        return;
      }
      if (loc.source !== 'manual-fallback') {
        setCurrentRoomId(loc.roomId);
      }
    };

    runBleCycle();
    const bleInterval = setInterval(runBleCycle, 6000);

    return () => {
      isMounted = false;
      clearInterval(bleInterval);
    };
  }, [isOffline, currentRoomId, activeTab]);

  useEffect(() => {
    if (isOffline) {
      setSeismicStatusText('Paused (Offline)');
      return;
    }

    let isMounted = true;

    const pollSeismicFeed = async () => {
      const event = await checkNearbyEarthquake();
      if (!isMounted) {
        return;
      }
      if (event) {
        setSeismicStatusText(
          `M${event.magnitude.toFixed(1)} (${event.distanceKm} km)`
        );
        if (event.id !== lastTriggeredEventId) {
          setLastTriggeredEventId(event.id);
          setIsShakingPhase(true);
        }
      } else {
        setSeismicStatusText('USGS Feed Active');
      }
    };

    pollSeismicFeed();
    const intervalId = setInterval(pollSeismicFeed, 15000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
    };
  }, [isOffline, lastTriggeredEventId]);

  const openDrawer = () => {
    setDrawerOpen(true);
    Animated.timing(drawerAnim, {
      toValue: 0,
      duration: 240,
      useNativeDriver: true,
    }).start();
  };

  const closeDrawer = () => {
    Animated.timing(drawerAnim, {
      toValue: -DRAWER_WIDTH,
      duration: 200,
      useNativeDriver: true,
    }).start(() => setDrawerOpen(false));
  };

  const handleTabPress = (index: number) => {
    setActiveTab(index);
    pagerRef.current?.scrollTo({ x: index * SCREEN_WIDTH, animated: true });
  };

  const handlePagerScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const pageIndex = Math.round(e.nativeEvent.contentOffset.x / SCREEN_WIDTH);
    if (pageIndex !== activeTab) {
      setActiveTab(pageIndex);
    }
  };

  const updatePassageState = (id: string, newState: EdgeState) => {
    setPassages((prev) =>
      prev.map((item) => (item.id === id ? { ...item, state: newState } : item))
    );
  };

  const edgeOverrides = useMemo(() => {
    const map: Record<string, EdgeState> = {};
    passages.forEach((p) => {
      p.edgePairs.forEach(([src, tgt]) => {
        map[`${src}->${tgt}`] = p.state;
      });
    });
    return map;
  }, [passages]);

  const routeResult = useMemo(
    () => computeReverseDijkstra(GRAPH, currentRoomId, edgeOverrides, false),
    [currentRoomId, edgeOverrides]
  );

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safeArea}>
        <StatusBar barStyle="dark-content" />

        <View style={styles.header}>
          <TouchableOpacity
            onPress={openDrawer}
            style={styles.menuButton}
            activeOpacity={0.7}>
            <View style={styles.hamburgerLine} />
            <View style={[styles.hamburgerLine, { width: 14 }]} />
            <View style={styles.hamburgerLine} />
          </TouchableOpacity>

          <View style={styles.headerCenter}>
            <Text style={styles.headerTitle}>M Block Evacuation</Text>
            <Text style={styles.headerSubtitle}>
              Izmir University of Economics
            </Text>
          </View>

          <View
            style={[
              styles.connectionPill,
              isOffline ? styles.pillOffline : styles.pillOnline,
            ]}>
            <View
              style={[
                styles.statusDot,
                { backgroundColor: isOffline ? '#D97706' : '#16A34A' },
              ]}
            />
            <Text
              style={[
                styles.connectionText,
                { color: isOffline ? '#B45309' : '#15803D' },
              ]}>
              {isOffline ? 'Offline' : 'Live'}
            </Text>
          </View>
        </View>

        {isShakingPhase ? (
          <ShakingScreen
            currentRoomId={currentRoomId}
            onShakingStopped={() => setIsShakingPhase(false)}
          />
        ) : (
          <ScrollView
            ref={pagerRef}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={handlePagerScroll}
            style={styles.pager}>
            <RouteScreen
              graph={GRAPH}
              activeFloor={1}
              currentRoomId={currentRoomId}
              routeResult={routeResult}
              edgeOverrides={edgeOverrides}
              isOffline={isOffline}
              onPressReportHint={() => handleTabPress(1)}
            />

            <ReportScreen
              passages={passages}
              onUpdatePassageState={updatePassageState}
            />

            <BleTestScreen />
          </ScrollView>
        )}

        <View style={styles.bottomBar}>
          <TouchableOpacity
            style={styles.tabItem}
            onPress={() => handleTabPress(0)}
            activeOpacity={0.8}>
            <View
              style={[
                styles.tabIndicator,
                activeTab === 0 && styles.tabIndicatorActive,
              ]}
            />
            <Text
              style={[
                styles.tabLabel,
                activeTab === 0 && styles.tabLabelActive,
              ]}>
              Route
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.tabItem}
            onPress={() => handleTabPress(1)}
            activeOpacity={0.8}>
            <View
              style={[
                styles.tabIndicator,
                activeTab === 1 && styles.tabIndicatorActive,
              ]}
            />
            <Text
              style={[
                styles.tabLabel,
                activeTab === 1 && styles.tabLabelActive,
              ]}>
              Report
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.tabItem}
            onPress={() => handleTabPress(2)}
            activeOpacity={0.8}>
            <View
              style={[
                styles.tabIndicator,
                activeTab === 2 && styles.tabIndicatorActive,
              ]}
            />
            <Text
              style={[
                styles.tabLabel,
                activeTab === 2 && styles.tabLabelActive,
              ]}>
              BLE Test
            </Text>
          </TouchableOpacity>
        </View>

        <SideDrawer
          visible={drawerOpen}
          drawerAnim={drawerAnim}
          onClose={closeDrawer}
          currentRoomId={currentRoomId}
          onSelectRoom={setCurrentRoomId}
          isOffline={isOffline}
          onToggleOffline={setIsOffline}
          isShakingPhase={isShakingPhase}
          onToggleShaking={setIsShakingPhase}
          seismicStatusText={seismicStatusText}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  header: {
    height: 60,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  menuButton: {
    width: 36,
    height: 36,
    justifyContent: 'center',
    gap: 5,
  },
  hamburgerLine: {
    width: 20,
    height: 2,
    backgroundColor: '#111827',
    borderRadius: 1,
  },
  headerCenter: {
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#111827',
  },
  headerSubtitle: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 1,
  },
  connectionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    gap: 6,
  },
  pillOnline: {
    backgroundColor: '#F0FDF4',
  },
  pillOffline: {
    backgroundColor: '#FFFBEB',
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  connectionText: {
    fontSize: 12,
    fontWeight: '600',
  },
  pager: {
    flex: 1,
    backgroundColor: '#F6F7F9',
  },
  bottomBar: {
    height: 58,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E5E7EB',
    flexDirection: 'row',
  },
  tabItem: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  tabIndicator: {
    position: 'absolute',
    top: 0,
    width: 44,
    height: 3,
    borderBottomLeftRadius: 3,
    borderBottomRightRadius: 3,
    backgroundColor: 'transparent',
  },
  tabIndicatorActive: {
    backgroundColor: '#111827',
  },
  tabLabel: {
    fontSize: 13,
    fontWeight: '500',
    color: '#6B7280',
  },
  tabLabelActive: {
    fontWeight: '700',
    color: '#111827',
  },
});