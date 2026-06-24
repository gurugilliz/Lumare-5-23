import React from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { colors, spacing, radius, typography, regimeColor } from "@theme";

interface Props {
  streams: any[] | null;
  onPress: () => void;
}

export function BotStatusCard({ streams, onPress }: Props) {
  const activeCount  = streams?.filter((s: any) => s.trade_eligible)?.length ?? 0;
  const totalStreams  = streams?.length ?? 0;
  const topStream    = streams?.filter((s: any) => s.score > 0)
    ?.sort((a: any, b: any) => b.score - a.score)?.[0];

  return (
    <TouchableOpacity onPress={onPress} style={styles.card} activeOpacity={0.8}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <View style={[styles.statusDot, {
            backgroundColor: activeCount > 0 ? colors.profit : colors.textTertiary }]} />
          <Text style={styles.title}>Bot</Text>
          <Text style={styles.subtitle}>Paper Trading</Text>
        </View>
        <Text style={styles.arrow}>›</Text>
      </View>

      <View style={styles.statsRow}>
        <View style={styles.stat}>
          <Text style={styles.statValue}>{totalStreams}</Text>
          <Text style={styles.statLabel}>Streams</Text>
        </View>
        <View style={styles.stat}>
          <Text style={[styles.statValue, { color: activeCount > 0 ? colors.profit : colors.textTertiary }]}>
            {activeCount}
          </Text>
          <Text style={styles.statLabel}>Active</Text>
        </View>
        {topStream && (
          <View style={styles.stat}>
            <Text style={styles.statValue}>{topStream.symbol}</Text>
            <Text style={styles.statLabel}>{topStream.score.toFixed(0)} score</Text>
          </View>
        )}
      </View>

      {!totalStreams && (
        <Text style={styles.emptyText}>
          Market closed · Bot evaluates next market open
        </Text>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.bgSecondary, borderRadius: radius.xl,
    padding: spacing.lg, borderWidth: 1, borderColor: colors.border },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    marginBottom: spacing.md },
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  title:    { fontFamily: typography.heading, fontSize: 16, color: colors.textPrimary },
  subtitle: { fontFamily: typography.mono, fontSize: 10, color: colors.textTertiary,
    paddingHorizontal: 6, paddingVertical: 2, backgroundColor: colors.bgElevated,
    borderRadius: radius.sm },
  arrow: { fontFamily: typography.body, fontSize: 18, color: colors.textTertiary },

  statsRow: { flexDirection: "row", gap: spacing.xl },
  stat:     { alignItems: "center" },
  statValue:{ fontFamily: typography.mono, fontSize: 18, color: colors.textPrimary, fontWeight: "700" },
  statLabel:{ fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    textTransform: "uppercase", letterSpacing: 1, marginTop: 2 },

  emptyText: { fontFamily: typography.mono, fontSize: 11, color: colors.textTertiary, marginTop: spacing.xs },
});
