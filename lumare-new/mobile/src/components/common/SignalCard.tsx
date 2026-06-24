import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { colors, spacing, radius, scoreColor, typography } from "@theme";
import type { SignalScore } from "@api";

interface Props { signal: SignalScore; }

export function SignalCard({ signal }: Props) {
  const cs = signal.component_scores ?? {};
  const engines = ["trend","momentum","structure","flow","macro"];

  return (
    <View style={styles.card}>
      {/* Score bars per engine */}
      {engines.map(e => {
        const raw = cs[e]?.raw_score ?? 0;
        return (
          <View key={e} style={styles.engineRow}>
            <Text style={styles.engineName}>{e}</Text>
            <View style={styles.barTrack}>
              <View style={[styles.barFill, {
                width: `${raw}%` as any,
                backgroundColor: scoreColor(raw),
              }]} />
            </View>
            <Text style={[styles.engineScore, { color: scoreColor(raw) }]}>
              {raw.toFixed(0)}
            </Text>
          </View>
        );
      })}

      {/* Signals active */}
      {signal.signals_active && signal.signals_active.length > 0 && (
        <View style={styles.tagsRow}>
          {signal.signals_active.slice(0, 4).map((s: string, i: number) => (
            <View key={i} style={styles.tag}>
              <Text style={styles.tagText}>{s.replace(/_/g, " ")}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.bgSecondary, borderRadius: radius.xl,
    padding: spacing.lg, borderWidth: 1, borderColor: colors.border, gap: spacing.md },
  engineRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  engineName: { fontFamily: typography.mono, fontSize: 10, color: colors.textTertiary,
    textTransform: "uppercase", letterSpacing: 1, width: 80 },
  barTrack: { flex: 1, height: 4, backgroundColor: colors.bgElevated,
    borderRadius: 2, overflow: "hidden" },
  barFill: { height: 4, borderRadius: 2 },
  engineScore: { fontFamily: typography.mono, fontSize: 12, width: 28, textAlign: "right" },
  tagsRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: spacing.xs },
  tag: { backgroundColor: colors.bgElevated, borderRadius: radius.sm,
    paddingHorizontal: spacing.sm, paddingVertical: 3 },
  tagText: { fontFamily: typography.mono, fontSize: 9, color: colors.textSecondary },
});
