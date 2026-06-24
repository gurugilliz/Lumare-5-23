import React from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { colors, spacing, radius, changeColor, typography } from "@theme";
import type { PriceData } from "@api";

interface Props {
  price: PriceData;
  onPress: () => void;
}

export function PriceRow({ price: p, onPress }: Props) {
  const isPositive = (p.change_24h ?? 0) >= 0;
  return (
    <TouchableOpacity onPress={onPress} style={styles.row} activeOpacity={0.7}>
      <View style={styles.symbolCol}>
        <Text style={styles.symbol}>{p.symbol.replace("USDT", "")}</Text>
        {p.volume_24h != null && (
          <Text style={styles.volume}>
            Vol {p.volume_24h >= 1e9 ? (p.volume_24h/1e9).toFixed(1)+"B" :
              p.volume_24h >= 1e6 ? (p.volume_24h/1e6).toFixed(1)+"M" : p.volume_24h.toFixed(0)}
          </Text>
        )}
      </View>
      <View style={styles.priceCol}>
        <Text style={styles.price}>
          ${p.price < 10 ? p.price.toFixed(4) :
            p.price < 1000 ? p.price.toFixed(2) :
            p.price.toLocaleString(undefined, { maximumFractionDigits: 0 })}
        </Text>
        <View style={[styles.changeBadge, {
          backgroundColor: isPositive ? colors.profit + "15" : colors.loss + "15"
        }]}>
          <Text style={[styles.change, { color: changeColor(p.change_24h) }]}>
            {(p.change_24h ?? 0) >= 0 ? "+" : ""}{(p.change_24h ?? 0).toFixed(2)}%
          </Text>
        </View>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    paddingHorizontal: spacing.lg, paddingVertical: spacing.md,
    borderBottomWidth: 1, borderBottomColor: colors.border },
  symbolCol: {},
  symbol: { fontFamily: typography.headingMd, fontSize: 15, color: colors.textPrimary },
  volume: { fontFamily: typography.mono, fontSize: 10, color: colors.textTertiary, marginTop: 2 },
  priceCol: { alignItems: "flex-end", gap: 4 },
  price: { fontFamily: typography.mono, fontSize: 15, color: colors.textPrimary, fontWeight: "700" },
  changeBadge: { borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 2 },
  change: { fontFamily: typography.mono, fontSize: 11 },
});
