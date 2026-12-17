import { Stack, useIsFocused } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { SafeAreaView, useSafeAreaFrame } from 'react-native-safe-area-context';
import { useTheme } from '@/ui/ThemeContext';

const EDGE_HEIGHT = 24;
const REVEAL_DURATION_MS = 3000;

export function AndroidTabContainer({ children }: React.PropsWithChildren) {
  const { theme } = useTheme();
  const focused = useIsFocused();
  const { height } = useSafeAreaFrame();
  const startY = useRef(0);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (!focused) {
      setRevealed(false);
      return;
    }
    if (!revealed) return;
    const timer = setTimeout(() => setRevealed(false), REVEAL_DURATION_MS);
    return () => clearTimeout(timer);
  }, [focused, revealed]);

  // Android's transient overlay doesn't update the safe area. Request a normal
  // reveal for the swipe so the live inset tracks the actual navigation bar.
  return (
    <SafeAreaView
      edges={['bottom']}
      style={{ flex: 1, backgroundColor: theme.surface }}
      onStartShouldSetResponderCapture={({ nativeEvent }) => {
        startY.current = nativeEvent.pageY;
        return false;
      }}
      onMoveShouldSetResponderCapture={({ nativeEvent }) =>
        !revealed &&
        startY.current >= height - EDGE_HEIGHT &&
        startY.current - nativeEvent.pageY >= EDGE_HEIGHT
      }
      onResponderGrant={() => setRevealed(true)}
    >
      {focused && <Stack.Screen options={{ navigationBarHidden: !revealed }} />}
      {children}
    </SafeAreaView>
  );
}
