import React, { useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet, Animated } from "react-native";
import Svg, { Polyline } from "react-native-svg";
import { colors, spacing, radius, scoreColor, typography } from "@theme";
import type { OptionContract } from "@api";

interface Props {
  contract: OptionContract;
}

export function OptionCard({ contract: c }: Props) {
  const [expanded, setExpanded] = useState(false);
  const isCall = c.type === "call";
  const color = isCall ? colors.profit : colors.loss;

  // Mini decay chart
  const decayPts = c.decay_curve?.slice(0, 10) ?? [];
  const maxVal = Math.max(...decayPts.map(p => p.value), c.mid || 1);
  const chartW = 80, chartH = 28;
  const pts = decayPts.map((p, i) =>
    `${(i / Math.max(decayPts.length - 1, 1)) * chartW},${chartH - (p.value / maxVal) * chartH}`
  ).join(" ");

  return (
    <TouchableOpacity onPress={() => setExpanded(v => !v)}
      style={[styles.card, { borderLeftColor: color, borderLeftWidth: 3 }]}
      activeOpacity={0.8}>

      {/* Top row */}
      <View style={styles.topRow}>
        <View style={styles.leftSection}>
          <View style={styles.typeRow}>
            <View style={[styles.typeBadge, { backgroundColor: color + "20", borderColor: color + "40" }]}>
              <Text style={[styles.typeText, { color }]}>{c.type.toUpperCase()}</Text>
            </View>
            <View style={[styles.moneyBadge, { backgroundColor: colors.bgElevated }]}>
              <Text style={styles.moneyText}>{c.moneyness}</Text>
            </View>
          </View>
          <Text style={styles.strike}>${c.strike.toLocaleString()} · {c.expiration.slice(5)}</Text>
          <Text style={styles.symbol}>{c.symbol} · {c.dte}d</Text>
        </View>

        <View style={styles.rightSection}>
          <Text style={[styles.score, { color: scoreColor(c.score) }]}>{c.score.toFixed(0)}</Text>
          <Text style={styles.mid}>${c.mid?.toFixed(2)}</Text>
          {decayPts.length > 1 && (
            <Svg width={chartW} height={chartH}>
              <Polyline points={pts} fill="none" stroke={colors.warning}
                strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
            </Svg>
          )}
        </View>
      </View>

      {/* Greeks row — always visible */}
      <View style={styles.greeksRow}>
        <Greek label="Δ" value={c.delta?.toFixed(2)} color={color} />
        <Greek label="Γ" value={c.gamma?.toFixed(3)} />
        <Greek label="Θ" value={c.theta != null ? `$${c.theta.toFixed(2)}/d` : "--"}
          color={colors.loss} />
        <Greek label="V" value={c.vega != null ? `$${c.vega.toFixed(2)}` : "--"}
          color={colors.info} />
        <Greek label="IV" value={c.iv != null ? `${c.iv.toFixed(0)}%` : "--"} />
      </View>

      {/* Expanded details */}
      {expanded && (
        <View style={styles.expanded}>
          <View style={styles.expandedRow}>
            <Detail label="Intrinsic" value={`$${c.intrinsic_value?.toFixed(2)}`} />
            <Detail label="Time Value" value={`$${c.time_value?.toFixed(2)}`} />
            <Detail label="Breakeven" value={`$${c.breakeven?.toFixed(2)}`} />
            <Detail label="OI" value={(c.open_interest ?? 0).toLocaleString()} />
          </View>
          {c.days_until_worthless != null && (
            <View style={styles.decayWarning}>
              <Text style={styles.decayWarningText}>
                ⚠ Time value fully decays in ~{c.days_until_worthless}d at current theta
              </Text>
            </View>
          )}
          <View style={styles.bidAsk}>
            <Text style={styles.bidAskText}>
              Bid ${c.bid?.toFixed(2)} · Ask ${c.ask?.toFixed(2)} ·
              Spread {c.bid && c.ask ? ((c.ask - c.bid) / c.ask * 100).toFixed(1) : "--"}%
            </Text>
          </View>
        </View>
      )}
    </TouchableOpacity>
  );
}

function Greek({ label, value, color = colors.textSecondary }: {
  label: string; value?: string | null; color?: string;
}) {
  return (
    <View style={{ alignItems: "center", flex: 1 }}>
      <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 9, color: colors.textTertiary }}>{label}</Text>
      <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 11, color, fontWeight: "700" }}>
        {value ?? "--"}
      </Text>
    </View>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ alignItems: "center", flex: 1 }}>
      <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 8, color: colors.textTertiary,
        textTransform: "uppercase", letterSpacing: 1 }}>{label}</Text>
      <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 12, color: colors.textPrimary,
        fontWeight: "700", marginTop: 2 }}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.bgSecondary, borderRadius: radius.lg, padding: spacing.md,
    marginBottom: spacing.sm, borderWidth: 1, borderColor: colors.border, overflow: "hidden" },
  topRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: spacing.sm },
  leftSection: { flex: 1, gap: 3 },
  typeRow: { flexDirection: "row", gap: 4, marginBottom: 2 },
  typeBadge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, borderWidth: 1 },
  typeText:  { fontFamily: "SpaceMono-Regular", fontSize: 9, fontWeight: "700", letterSpacing: 1 },
  moneyBadge:{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4 },
  moneyText: { fontFamily: "SpaceMono-Regular", fontSize: 9, color: colors.textTertiary },
  strike:    { fontFamily: "SpaceMono-Regular", fontSize: 13, color: colors.textPrimary, fontWeight: "700" },
  symbol:    { fontFamily: "SpaceMono-Regular", fontSize: 10, color: colors.textTertiary },
  rightSection: { alignItems: "flex-end", gap: 2 },
  score: { fontFamily: "SpaceGrotesk-Bold", fontSize: 20 },
  mid:   { fontFamily: "SpaceMono-Regular", fontSize: 14, color: colors.textPrimary },
  greeksRow: { flexDirection: "row", borderTopWidth: 1, borderTopColor: colors.border,
    paddingTop: spacing.sm, gap: 2 },
  expanded: { borderTopWidth: 1, borderTopColor: colors.border, marginTop: spacing.sm,
    paddingTop: spacing.sm, gap: spacing.sm },
  expandedRow: { flexDirection: "row" },
  decayWarning: { backgroundColor: colors.loss + "10", borderRadius: radius.sm,
    padding: spacing.sm, borderWidth: 1, borderColor: colors.loss + "20" },
  decayWarningText: { fontFamily: "SpaceMono-Regular", fontSize: 10, color: colors.loss },
  bidAsk: {},
  bidAskText: { fontFamily: "SpaceMono-Regular", fontSize: 10, color: colors.textTertiary },
});
