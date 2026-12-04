import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
  DeviceEventEmitter,
  ViewStyle,
  TextStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiFetch } from '../../lib/api';

const CHANGED = 'myfng:crm-views-changed';
const DIRECT_MAX = 5;

type SavedRow = { id: string; name: string; filters: Record<string, unknown>; owner_id?: string };

export type CrmSavedFiltersDrawerStyles = {
  row: ViewStyle;
  rowText: TextStyle;
  child: ViewStyle;
  childText: TextStyle;
  rowActive?: ViewStyle;
  rowTextActive?: TextStyle;
};

const defaultDrawerStyles: CrmSavedFiltersDrawerStyles = {
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  rowText: { flex: 1, fontSize: 14, fontWeight: '600', color: 'rgba(255,255,255,0.95)' },
  child: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingLeft: 44,
    paddingRight: 16,
  },
  childText: { flex: 1, fontSize: 13, fontWeight: '500', color: 'rgba(226,232,240,0.92)' },
};

function pickDirectViews(views: SavedRow[], activeViewId: string | undefined, showAll: boolean) {
  if (showAll || views.length <= DIRECT_MAX) return views;
  const head = views.slice(0, DIRECT_MAX);
  const activeIdx = views.findIndex((row) => row.id === activeViewId);
  if (activeIdx < DIRECT_MAX || activeIdx < 0) return head;
  const active = views[activeIdx];
  return [...head.slice(0, DIRECT_MAX - 1), active];
}

export default function CrmSavedFiltersDrawerSection({
  collapsed,
  onApply,
  drawerStyles,
  activeViewId,
}: {
  collapsed: boolean;
  onApply: (filters: Record<string, unknown>, name: string) => void;
  drawerStyles?: Partial<CrmSavedFiltersDrawerStyles>;
  activeViewId?: string;
}) {
  const ds = { ...defaultDrawerStyles, ...drawerStyles };
  const [showAll, setShowAll] = useState(false);
  const [views, setViews] = useState<SavedRow[]>([]);
  const [me, setMe] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await apiFetch<{ views?: unknown[]; me?: string }>('/api/lead-manager/saved-views');
      const rows = (Array.isArray(data?.views) ? data.views : [])
        .filter((row: any) => row?.filters?.kind === 'crm_leads')
        .map((row: any) => ({
          id: String(row.id),
          name: String(row.name || 'View'),
          filters: row.filters || {},
          owner_id: String(row.owner_id || ''),
        }));
      setViews(rows);
      setMe(String(data?.me || ''));
    } catch {
      setViews([]);
    }
  }, []);

  useEffect(() => {
    void load();
    const sub = DeviceEventEmitter.addListener(CHANGED, () => void load());
    return () => sub.remove();
  }, [load]);

  useEffect(() => {
    if (!activeViewId) return;
    const idx = views.findIndex((row) => row.id === activeViewId);
    if (idx >= DIRECT_MAX) setShowAll(true);
  }, [activeViewId, views]);

  const visible = useMemo(
    () => pickDirectViews(views, activeViewId, showAll),
    [views, activeViewId, showAll],
  );
  const hiddenCount = showAll ? 0 : Math.max(0, views.length - visible.length);

  const remove = (id: string, name: string) => {
    Alert.alert('Remove filter view?', `"${name}" hata dena hai?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiFetch(`/api/lead-manager/saved-views?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
            setViews((prev) => prev.filter((row) => row.id !== id));
            DeviceEventEmitter.emit(CHANGED);
          } catch (e: unknown) {
            Alert.alert('Failed', e instanceof Error ? e.message : 'Could not remove view');
          }
        },
      },
    ]);
  };

  if (!views.length) return null;

  if (collapsed) {
    return (
      <TouchableOpacity style={styles.rowCollapsed} accessibilityLabel="Filters">
        <Ionicons name="filter-outline" size={22} color="#fff" />
      </TouchableOpacity>
    );
  }

  const renderRow = (row: SavedRow) => {
    const active = row.id === activeViewId;
    return (
      <View key={row.id} style={[ds.child, active && ds.rowActive]}>
        <TouchableOpacity style={{ flex: 1, minWidth: 0 }} onPress={() => onApply(row.filters, row.name)}>
          <Text style={[ds.childText, active && ds.rowTextActive]} numberOfLines={1}>
            {row.name}
          </Text>
        </TouchableOpacity>
        {row.owner_id === me || !row.owner_id ? (
          <TouchableOpacity onPress={() => remove(row.id, row.name)} hitSlop={8} accessibilityLabel="Remove">
            <Ionicons name="trash-outline" size={16} color="rgba(255,255,255,0.75)" />
          </TouchableOpacity>
        ) : null}
      </View>
    );
  };

  const groupActive = views.some((row) => row.id === activeViewId);

  return (
    <View style={styles.wrap}>
      <View style={[ds.row, groupActive && ds.rowActive]} accessibilityRole="header">
        <Ionicons name="options-outline" size={20} color="rgba(255,255,255,0.92)" />
        <Text style={[ds.rowText, groupActive && ds.rowTextActive]}>Filters</Text>
      </View>
      {visible.map(renderRow)}
      {hiddenCount > 0 ? (
        <TouchableOpacity
          style={[ds.child, styles.moreRow]}
          onPress={() => setShowAll(true)}
          activeOpacity={0.75}
          accessibilityLabel={`${hiddenCount} more saved filters`}
        >
          <View style={styles.plusCircle}>
            <Ionicons name="add" size={18} color="#fff" />
          </View>
          <Text style={ds.childText}>{hiddenCount} more</Text>
        </TouchableOpacity>
      ) : showAll && views.length > DIRECT_MAX ? (
        <TouchableOpacity style={ds.child} onPress={() => setShowAll(false)}>
          <Text style={styles.lessText}>Show less</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

export function emitCrmViewsChanged() {
  DeviceEventEmitter.emit(CHANGED);
}

const styles = StyleSheet.create({
  wrap: { marginTop: 0, marginBottom: 0 },
  rowCollapsed: { paddingVertical: 10, alignItems: 'center' },
  moreRow: { gap: 10 },
  plusCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lessText: { fontSize: 13, fontWeight: '500', color: 'rgba(226,232,240,0.72)' },
});