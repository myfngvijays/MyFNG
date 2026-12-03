import React, { useEffect, useRef } from 'react';
import { Animated, DeviceEventEmitter, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSwipeDismissCard } from './useSwipeDismissCard';

export const CRM_MANUAL_LEADS_EVENT = 'crm:manualLeadsAssigned';

export type ManualLeadsAssignedPayload = {
  key: string;
  title: string;
  message?: string;
  leadId?: string;
  count?: number;
};

export function emitManualLeadsAssignedPopup(payload: Omit<ManualLeadsAssignedPayload, 'key'> & { key?: string }) {
  const title = String(payload.title || '').trim();
  if (!title) return;
  DeviceEventEmitter.emit(CRM_MANUAL_LEADS_EVENT, {
    key: String(payload.key || `manual-${Date.now()}`),
    title,
    message: payload.message ? String(payload.message) : undefined,
    leadId: payload.leadId ? String(payload.leadId) : undefined,
    count: payload.count,
  } satisfies ManualLeadsAssignedPayload);
}

export function ManualLeadsAssignedPopupCard({
  payload,
  onOpen,
  onDismiss,
}: {
  payload: ManualLeadsAssignedPayload;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const scale = useRef(new Animated.Value(0.92)).current;
  const fade = useRef(new Animated.Value(0)).current;
  const { panHandlers, panX, panY, swipeOpacity } = useSwipeDismissCard(onDismiss);

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fade, { toValue: 1, duration: 220, useNativeDriver: true }),
      Animated.spring(scale, { toValue: 1, friction: 7, tension: 90, useNativeDriver: true }),
    ]).start();
    const t = setTimeout(onDismiss, 7000);
    return () => clearTimeout(t);
  }, [fade, onDismiss, scale]);

  return (
    <Animated.View
      {...panHandlers}
      style={[
        styles.card,
        {
          opacity: Animated.multiply(fade, swipeOpacity),
          transform: [{ translateX: panX }, { translateY: panY }, { scale }],
        },
      ]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <View style={styles.iconWrap}>
        <Ionicons name="people" size={22} color="#6D28D9" />
      </View>
      <TouchableOpacity style={styles.body} activeOpacity={0.85} onPress={onOpen}>
        <Text style={styles.kicker}>Leads assigned</Text>
        <Text style={styles.name} numberOfLines={2}>
          {payload.title}
        </Text>
        {payload.message ? (
          <Text style={styles.meta} numberOfLines={2}>
            {payload.message}
          </Text>
        ) : null}
      </TouchableOpacity>
      <TouchableOpacity onPress={onDismiss} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
        <Ionicons name="close" size={18} color="#64748B" />
      </TouchableOpacity>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#F5F3FF',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderWidth: 1,
    borderColor: '#DDD6FE',
    shadowColor: '#4C1D95',
    shadowOpacity: 0.18,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 10,
  },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#EDE9FE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, minWidth: 0 },
  kicker: { fontSize: 11, fontWeight: '800', color: '#6D28D9', letterSpacing: 0.3 },
  name: { fontSize: 14, fontWeight: '800', color: '#0F172A', marginTop: 2 },
  meta: { fontSize: 12, fontWeight: '600', color: '#475569', marginTop: 4 },
});