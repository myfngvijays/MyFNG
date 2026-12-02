import { useMemo, useRef } from 'react';
import { Animated, PanResponder } from 'react-native';

const DISMISS_DX = 72;
const DISMISS_DY_UP = 52;

/** Swipe left, right, or up to dismiss floating CRM cards (keeps tap-to-open on small movement). */
export function useSwipeDismissCard(onDismiss: () => void) {
  const pan = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const opacity = useRef(new Animated.Value(1)).current;
  const dismissing = useRef(false);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_evt, g) =>
          Math.abs(g.dx) > 6 || Math.abs(g.dy) > 6,
        onMoveShouldSetPanResponderCapture: (_evt, g) =>
          Math.abs(g.dx) > 10 || Math.abs(g.dy) > 10,
        onPanResponderMove: (_evt, g) => {
          pan.setValue({ x: g.dx, y: g.dy });
          const dist = Math.sqrt(g.dx * g.dx + g.dy * g.dy);
          opacity.setValue(Math.max(0.4, 1 - dist / 240));
        },
        onPanResponderRelease: (_evt, g) => {
          const up = g.dy < -DISMISS_DY_UP;
          const side = Math.abs(g.dx) > DISMISS_DX;
          const flickUp = g.vy < -0.45;
          const flickSide = Math.abs(g.vx) > 0.45;
          if (up || side || flickUp || flickSide) {
            if (dismissing.current) return;
            dismissing.current = true;
            const exitX = g.dx >= 0 ? 420 : -420;
            const exitY = g.dy < 0 ? -180 : g.dy > 0 ? 180 : 0;
            Animated.parallel([
              Animated.timing(pan, {
                toValue: { x: g.dx + exitX, y: g.dy + exitY },
                duration: 160,
                useNativeDriver: true,
              }),
              Animated.timing(opacity, { toValue: 0, duration: 160, useNativeDriver: true }),
            ]).start(() => onDismiss());
            return;
          }
          Animated.parallel([
            Animated.spring(pan, { toValue: { x: 0, y: 0 }, useNativeDriver: true, friction: 8 }),
            Animated.timing(opacity, { toValue: 1, duration: 120, useNativeDriver: true }),
          ]).start();
        },
        onPanResponderTerminate: () => {
          Animated.parallel([
            Animated.spring(pan, { toValue: { x: 0, y: 0 }, useNativeDriver: true, friction: 8 }),
            Animated.timing(opacity, { toValue: 1, duration: 120, useNativeDriver: true }),
          ]).start();
        },
      }),
    [onDismiss, opacity, pan],
  );

  return {
    panHandlers: panResponder.panHandlers,
    panX: pan.x,
    panY: pan.y,
    swipeOpacity: opacity,
  };
}