import React, { useEffect, useState } from "react";
import { View, Text, ScrollView, StyleSheet, ActivityIndicator } from "react-native";
import { apiFetch } from "@api";
import { colors, spacing, radius, typography } from "@theme";

export function FlowFeed() {
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch<any>("/api/flow/options-sweep?limit=20")
      .then(d => { if (d?.sweeps) setData(d.sweeps); })
      .finally(() => setLoading(false));
  }, []);

  if (loading) return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
      <ActivityIndicator color={colors.profit} />
    </View>
  );

  if (!data.length) return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>Options Flow</Text>
      <Text style={styles.emptyText}>Connect Unusual Whales API for live sweep data</Text>
    </View>
  );

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 100 }}>
      {data.map((s: any, i) => (
        <View key={i} style={styles.row}>
          <View style={[styles.badge, { backgroundColor: s.type === "CALL"
            ? colors.profit + "20" : colors.loss + "20" }]}>
            <Text style={[styles.badgeText, { color: s.type === "CALL" ? colors.profit : colors.loss }]}>
              {s.type}
            </Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.symbol}>{s.symbol}</Text>
            <Text style={styles.detail}>
              ${s.strike} exp {s.expiration} · ${(s.premium/1e6).toFixed(1)}M premium
            </Text>
          </View>
          <Text style={styles.time}>{s.time ?? ""}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  empty: { flex: 1, justifyContent: "center", alignItems: "center", padding: 40 },
  emptyTitle: { fontFamily: "SpaceGrotesk-Bold", fontSize: 18, color: colors.textSecondary, marginBottom: 8 },
  emptyText: { fontFamily: "SpaceMono-Regular", fontSize: 12, color: colors.textTertiary, textAlign: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md,
    paddingHorizontal: spacing.lg, paddingVertical: spacing.md,
    borderBottomWidth: 1, borderBottomColor: colors.border },
  badge: { borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 2, minWidth: 44, alignItems: "center" },
  badgeText: { fontFamily: "SpaceMono-Regular", fontSize: 11, fontWeight: "700" },
  symbol: { fontFamily: "SpaceGrotesk-Bold", fontSize: 14, color: colors.textPrimary },
  detail: { fontFamily: "SpaceMono-Regular", fontSize: 11, color: colors.textTertiary, marginTop: 2 },
  time: { fontFamily: "SpaceMono-Regular", fontSize: 10, color: colors.textTertiary },
});
