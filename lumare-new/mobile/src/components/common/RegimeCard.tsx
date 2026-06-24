import React, { useRef, useEffect } from "react";
import { View, Text, Animated, StyleSheet } from "react-native";
import { colors, spacing, radius, regimeColor, typography } from "@theme";
import type { RegimeData } from "@api";

const REGIME_DESC: Record<string, string> = {
  RISK_ON:   "Favorable — trend-following and momentum strategies active",
  RISK_OFF:  "Defensive — reduce exposure, favor cash and hedges",
  RANGE:     "Mean-reversion — sideways, low ADX",
  TREND:     "Strong directional move — trend-following dominant",
  EXPANSION: "Breakout conditions — high volume momentum",
  CHAOTIC:   "⚠ Extreme uncertainty — NO TRADING",
};

interface Props {
  regime: RegimeData | null;
  expanded?: boolean;
}

export function RegimeCard({ regime, expanded }: Props) {
  const pulseAnim = useRef(new Animated.Value(0.5)).current;
  const r = regime?.regime;

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1, duration: 1200, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 0.5, duration: 1200, useNativeDriver: true }),
      ])
    ).start();
  }, [pulseAnim]);

  const color = r ? regimeColor(r) : colors.textTertiary;

  return (
    <View style={[styles.card, { borderColor: color + "30" }]}>
      <View style={styles.row}>
        <Animated.View style={[styles.dot, { backgroundColor: color, opacity: pulseAnim }]} />
        <Text style={[styles.regime, { color }]}>{r ?? "Computing…"}</Text>
        {r === "CHAOTIC" && <Text style={styles.noTradeTag}>NO TRADE</Text>}
      </View>
      <Text style={styles.desc}>{r ? REGIME_DESC[r] ?? "" : "Fetching live regime from signal engines…"}</Text>
      {expanded && regime?.adx_value != null && (
        <View style={styles.metaRow}>
          <MetaItem label="ADX" value={regime.adx_value.toFixed(1)} />
          {regime.atr_percentile != null && (
            <MetaItem label="ATR %" value={regime.atr_percentile.toFixed(0) + "%"} />
          )}
          {regime.trigger_reason && (
            <MetaItem label="Trigger" value={regime.trigger_reason.replace(/_/g, " ")} />
          )}
        </View>
      )}
    </View>
  );
}

function MetaItem({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ alignItems: "center" }}>
      <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 8,
        color: colors.textTertiary, textTransform: "uppercase", letterSpacing: 1 }}>
        {label}
      </Text>
      <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 13,
        color: colors.textSecondary, fontWeight: "700", marginTop: 2 }}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.bgSecondary, borderRadius: radius.xl,
    padding: spacing.lg, borderWidth: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginBottom: spacing.sm },
  dot: { width: 10, height: 10, borderRadius: 5 },
  regime: { fontFamily: typography.mono, fontSize: 18, fontWeight: "700", letterSpacing: 1 },
  noTradeTag: { backgroundColor: colors.loss + "20", color: colors.loss,
    fontFamily: typography.mono, fontSize: 9, paddingHorizontal: 6, paddingVertical: 2,
    borderRadius: radius.sm, marginLeft: spacing.sm },
  desc: { fontFamily: typography.body, fontSize: 12, color: colors.textSecondary, lineHeight: 18 },
  metaRow: { flexDirection: "row", justifyContent: "space-around", marginTop: spacing.md,
    paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.border },
});
