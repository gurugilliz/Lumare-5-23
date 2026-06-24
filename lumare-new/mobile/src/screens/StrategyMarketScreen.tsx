import React from "react";
import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import { colors, spacing, radius, typography } from "@theme";

export function StrategyMarketScreen() {
  const nav = useNavigation<any>();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bgPrimary }} edges={["top"]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => nav.goBack()}>
          <Text style={styles.back}>‹</Text>
        </TouchableOpacity>
        <Text style={styles.title}>Strategy Marketplace</Text>
      </View>
      <View style={styles.coming}>
        <Text style={styles.comingIcon}>🏪</Text>
        <Text style={styles.comingTitle}>Coming Soon</Text>
        <Text style={styles.comingText}>
          Subscribe to, blend, and publish quantitative strategies.
          Launches after 6-month live trading validation.
        </Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1,
    borderBottomColor: colors.border },
  back: { fontSize: 20, color: colors.textSecondary },
  title: { fontFamily: typography.heading, fontSize: 20, color: colors.textPrimary },
  coming: { flex: 1, justifyContent: "center", alignItems: "center", padding: 40 },
  comingIcon: { fontSize: 48, marginBottom: 16 },
  comingTitle: { fontFamily: typography.heading, fontSize: 24, color: colors.textPrimary, marginBottom: 8 },
  comingText: { fontFamily: typography.body, fontSize: 13, color: colors.textSecondary,
    textAlign: "center", lineHeight: 20 },
});
