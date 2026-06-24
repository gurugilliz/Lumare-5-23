import React, { useEffect, useState } from "react";
import { View, Text, ScrollView, TouchableOpacity, Linking, StyleSheet } from "react-native";
import { api } from "@api";
import { colors, spacing, radius, typography } from "@theme";

export function AlphaFeed() {
  const [trades, setTrades] = useState<any[]>([]);

  useEffect(() => {
    api.congressional(30).then(d => { if (d?.trades) setTrades(d.trades); });
  }, []);

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 100 }}>
      <View style={{ padding: spacing.lg }}>
        <Text style={styles.notice}>
          STOCK Act disclosures · Trades reported 30-45 days after execution
        </Text>
      </View>
      {trades.slice(0, 30).map((t: any, i) => (
        <View key={i} style={styles.row}>
          <View style={{ flex: 1 }}>
            <View style={styles.topRow}>
              <Text style={styles.symbol}>{t.ticker}</Text>
              <View style={[styles.typeBadge, {
                backgroundColor: t.transaction_type === "Purchase"
                  ? colors.profit + "20" : colors.loss + "20"
              }]}>
                <Text style={[styles.typeText, {
                  color: t.transaction_type === "Purchase" ? colors.profit : colors.loss
                }]}>
                  {t.transaction_type === "Purchase" ? "BUY" : "SELL"}
                </Text>
              </View>
            </View>
            <Text style={styles.name}>{t.politician_name}</Text>
            <Text style={styles.amount}>{t.amount} · {t.disclosure_date?.slice(0,10)}</Text>
          </View>
          {t.url && (
            <TouchableOpacity onPress={() => Linking.openURL(t.url)}>
              <Text style={styles.viewLink}>View ›</Text>
            </TouchableOpacity>
          )}
        </View>
      ))}
      {!trades.length && (
        <View style={{ padding: 40, alignItems: "center" }}>
          <Text style={{ fontFamily: typography.mono, fontSize: 12, color: colors.textTertiary }}>
            Loading congressional trades…
          </Text>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  notice: { fontFamily: typography.mono, fontSize: 10, color: colors.textTertiary,
    backgroundColor: colors.bgSecondary, padding: spacing.sm, borderRadius: radius.md },
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border },
  topRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  symbol: { fontFamily: typography.heading, fontSize: 16, color: colors.textPrimary },
  typeBadge: { borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 2 },
  typeText:  { fontFamily: typography.mono, fontSize: 10, fontWeight: "700" },
  name:   { fontFamily: typography.body, fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  amount: { fontFamily: typography.mono, fontSize: 11, color: colors.textTertiary, marginTop: 2 },
  viewLink: { fontFamily: typography.mono, fontSize: 12, color: colors.info },
});
