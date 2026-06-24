import React from "react";
import { View, Text, StyleSheet, Dimensions } from "react-native";
import Svg, { G, Path, Circle } from "react-native-svg";
import { colors, typography } from "@theme";

const { width } = Dimensions.get("window");
const SIZE = Math.min(width * 0.55, 220);

interface Props {
  equity: number;
  crypto: number;
  fixed: number;
  commodities: number;
  intl: number;
  cash: number;
}

const SEGMENT_COLORS = [
  colors.info,
  colors.profit,
  colors.warning,
  colors.purple,
  colors.cyan,
  colors.textTertiary,
];

const SEGMENT_LABELS = ["Equities","Crypto","Fixed","Commod.","Intl","Cash"];

export function AllocationRing({ equity, crypto, fixed, commodities, intl, cash }: Props) {
  const segments = [equity, crypto, fixed, commodities, intl, cash];
  const total = segments.reduce((a, b) => a + b, 0);
  const cx = SIZE / 2;
  const cy = SIZE / 2;
  const r = SIZE * 0.38;
  const inner = SIZE * 0.24;
  const sw = r - inner;

  let cumAngle = -90;

  function arcPath(startDeg: number, pct: number) {
    const sweep = (pct / 100) * 360;
    const endDeg = startDeg + sweep - 1;
    const s = polar(startDeg, r);
    const e = polar(endDeg, r);
    const large = sweep > 180 ? 1 : 0;
    return `M ${s.x} ${s.y} A ${r} ${r} 0 ${large} 1 ${e.x} ${e.y}`;
  }

  function polar(angleDeg: number, radius: number) {
    const rad = (angleDeg * Math.PI) / 180;
    return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) };
  }

  return (
    <View style={styles.container}>
      <Svg width={SIZE} height={SIZE}>
        <Circle cx={cx} cy={cy} r={r + sw/2} fill="none"
          stroke={colors.bgElevated} strokeWidth={sw} />
        <G>
          {segments.map((pct, i) => {
            if (pct <= 0) return null;
            const path = arcPath(cumAngle, pct);
            cumAngle += (pct / 100) * 360;
            return (
              <Path key={i} d={path} fill="none"
                stroke={SEGMENT_COLORS[i]} strokeWidth={sw - 2}
                strokeLinecap="round" />
            );
          })}
        </G>
      </Svg>
      {/* Center label */}
      <View style={[styles.center, { width: inner * 2, height: inner * 2,
        borderRadius: inner, left: cx - inner, top: cy - inner }]}>
        <Text style={styles.centerLabel}>Allocation</Text>
        <Text style={styles.centerSub}>Paper</Text>
      </View>

      {/* Legend */}
      <View style={styles.legend}>
        {segments.map((pct, i) => pct > 0 ? (
          <View key={i} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: SEGMENT_COLORS[i] }]} />
            <Text style={styles.legendLabel}>{SEGMENT_LABELS[i]}</Text>
            <Text style={styles.legendPct}>{pct}%</Text>
          </View>
        ) : null)}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: "center", position: "relative" },
  center: { position: "absolute", justifyContent: "center", alignItems: "center",
    backgroundColor: colors.bgPrimary },
  centerLabel: { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    textTransform: "uppercase", letterSpacing: 1 },
  centerSub:   { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    textTransform: "uppercase" },
  legend: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center",
    gap: 8, marginTop: 12, paddingHorizontal: 16 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  legendDot:  { width: 6, height: 6, borderRadius: 3 },
  legendLabel:{ fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary },
  legendPct:  { fontFamily: typography.mono, fontSize: 9, color: colors.textSecondary },
});
