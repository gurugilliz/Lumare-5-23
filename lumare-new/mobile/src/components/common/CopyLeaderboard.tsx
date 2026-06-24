import React from "react";
import { View, Text, TouchableOpacity, ScrollView, StyleSheet } from "react-native";
import { colors, spacing, radius, scoreColor, typography } from "@theme";

const MOCK_STRATEGIES = [
  { name: "Yield Compass Auto", sharpe: 2.1, winRate: 64, maxDD: 8.2, subscribers: 0, live: false },
  { name: "Momentum Scalp", sharpe: 1.8, winRate: 58, maxDD: 12.1, subscribers: 0, live: false },
  { name: "Macro Rotation", sharpe: 1.5, winRate: 55, maxDD: 9.8, subscribers: 0, live: false },
];

export function CopyLeaderboard() {
  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 100 }}>
      <View style={{ backgroundColor: colors.warning + "10", borderRadius: 12, padding: 12,
        marginBottom: 16, borderWidth: 1, borderColor: colors.warning + "30" }}>
        <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 10, color: colors.warning }}>
          PAPER STRATEGIES — Strategy Marketplace launches after live trading validation
        </Text>
      </View>
      {MOCK_STRATEGIES.map((s, i) => (
        <View key={i} style={styles.card}>
          <Text style={styles.name}>{s.name}</Text>
          <View style={styles.statsRow}>
            <Stat label="Sharpe" value={s.sharpe.toFixed(1)} color={scoreColor(s.sharpe * 30)} />
            <Stat label="Win Rate" value={`${s.winRate}%`} color={scoreColor(s.winRate)} />
            <Stat label="Max DD" value={`${s.maxDD}%`} color={colors.loss} />
            <Stat label="Subs" value={`${s.subscribers}`} />
          </View>
          <TouchableOpacity style={styles.subscribeBtn}>
            <Text style={styles.subscribeBtnText}>Subscribe (Coming Soon)</Text>
          </TouchableOpacity>
        </View>
      ))}
    </ScrollView>
  );
}

function Stat({ label, value, color = colors.textPrimary }: any) {
  return (
    <View style={{ alignItems: "center" }}>
      <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 9, color: colors.textTertiary,
        textTransform: "uppercase", letterSpacing: 1 }}>{label}</Text>
      <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 14, color, fontWeight: "700", marginTop: 2 }}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.bgSecondary, borderRadius: 14, padding: 16, marginBottom: 12,
    borderWidth: 1, borderColor: colors.border },
  name: { fontFamily: "SpaceGrotesk-Bold", fontSize: 15, color: colors.textPrimary, marginBottom: 12 },
  statsRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: 12 },
  subscribeBtn: { backgroundColor: colors.bgElevated, borderRadius: 10, padding: 10,
    alignItems: "center", borderWidth: 1, borderColor: colors.border },
  subscribeBtnText: { fontFamily: "SpaceGrotesk-Medium", fontSize: 12, color: colors.textTertiary },
});
