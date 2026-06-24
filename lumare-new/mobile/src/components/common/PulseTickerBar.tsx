import React, { useRef, useEffect } from "react";
import { View, Text, ScrollView, Animated, StyleSheet } from "react-native";
import { colors, spacing, typography, changeColor } from "@theme";
import type { PriceData } from "@api";

interface Props {
  prices: PriceData[];
}

export function PulseTickerBar({ prices }: Props) {
  if (!prices.length) return null;

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.bar}
      contentContainerStyle={styles.content}
    >
      {prices.map((p) => (
        <View key={p.symbol} style={styles.item}>
          <Text style={styles.symbol}>{p.symbol.replace("USDT", "")}</Text>
          <Text style={styles.price}>
            {p.price < 10 ? p.price.toFixed(4) :
             p.price < 1000 ? p.price.toFixed(2) :
             p.price.toLocaleString(undefined, { maximumFractionDigits: 0 })}
          </Text>
          {p.change_24h != null && (
            <Text style={[styles.change, { color: changeColor(p.change_24h) }]}>
              {p.change_24h >= 0 ? "+" : ""}{p.change_24h.toFixed(2)}%
            </Text>
          )}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  bar: { borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.border,
    backgroundColor: colors.bgSecondary, maxHeight: 36 },
  content: { paddingHorizontal: spacing.lg, alignItems: "center", gap: spacing.xl },
  item:   { flexDirection: "row", alignItems: "center", gap: 4 },
  symbol: { fontFamily: typography.mono, fontSize: 10, color: colors.textTertiary },
  price:  { fontFamily: typography.mono, fontSize: 11, color: colors.textPrimary, fontWeight: "700" },
  change: { fontFamily: typography.mono, fontSize: 10 },
});
