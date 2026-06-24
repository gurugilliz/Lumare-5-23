/**
 * Upgrade Screen — tiered pricing with Stripe payment flow.
 */
import React, { useState } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet, Alert,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { colors, spacing, radius, typography } from "@theme";

const TIERS = [
  {
    id: "core",
    name: "Core",
    price: "Free",
    priceSub: "forever",
    color: colors.textSecondary,
    features: [
      "Live market prices (equities + crypto)",
      "Intel signal analysis — 5 engines",
      "Macro regime + Yield Compass",
      "Paper trading bot",
      "Congressional trades (Alpha tab)",
      "Options intelligence — market scan",
      "Charts (TradingView)",
    ],
    cta: "Current Plan",
    disabled: true,
  },
  {
    id: "wealth",
    name: "Wealth",
    price: "$49",
    priceSub: "/ month",
    color: colors.info,
    badge: "Most Popular",
    features: [
      "Everything in Core",
      "Bot auto-trading (paper + live)",
      "18-stream multi-timeframe engine",
      "Smart Alerts — regime, score, congressional",
      "Earnings Intelligence calendar",
      "P&L Attribution by regime + season",
      "Voice + text trade commands",
      "Priority signal feed",
    ],
    cta: "Upgrade to Wealth",
    disabled: false,
  },
  {
    id: "private",
    name: "Private",
    price: "$199",
    priceSub: "/ month",
    color: colors.warning,
    badge: "Institutional",
    features: [
      "Everything in Wealth",
      "Adaptive learning bot (ML-enhanced)",
      "Polygon S3 bulk data access",
      "Strategy Marketplace access",
      "Sector rotation intelligence",
      "Social sentiment integration",
      "Concierge onboarding",
      "Early access to all new features",
    ],
    cta: "Upgrade to Private",
    disabled: false,
  },
];

export function UpgradeScreen() {
  const nav = useNavigation<any>();
  const [selected, setSelected] = useState<string>("wealth");

  const handleUpgrade = (tier: typeof TIERS[0]) => {
    if (tier.disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    // Stripe checkout — open web flow
    Alert.alert(
      `Upgrade to ${tier.name}`,
      `${tier.price}${tier.priceSub}\n\nYou'll be redirected to secure Stripe checkout.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Continue",
          onPress: () => {
            // In production: open Stripe checkout URL
            Alert.alert("Coming Soon", "Stripe billing will be live once the LLC is finalized.");
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => nav.goBack()} style={styles.closeBtn}>
          <Text style={styles.closeText}>✕</Text>
        </TouchableOpacity>
        <Text style={styles.title}>Upgrade Lumare</Text>
        <View style={{ width: 32 }} />
      </View>

      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 60 }}
        showsVerticalScrollIndicator={false}>
        <Text style={styles.subtitle}>
          Institutional-grade intelligence. Your edge, your rules.
        </Text>

        {TIERS.map(tier => (
          <TouchableOpacity
            key={tier.id}
            onPress={() => setSelected(tier.id)}
            style={[styles.tierCard, selected === tier.id && {
              borderColor: tier.color + "60",
              backgroundColor: tier.color + "08",
            }]}
            activeOpacity={0.8}
          >
            {tier.badge && (
              <View style={[styles.badge, { backgroundColor: tier.color + "20",
                borderColor: tier.color + "40" }]}>
                <Text style={[styles.badgeText, { color: tier.color }]}>{tier.badge}</Text>
              </View>
            )}

            <View style={styles.tierHeader}>
              <Text style={[styles.tierName, { color: tier.color }]}>{tier.name}</Text>
              <View style={styles.priceRow}>
                <Text style={styles.price}>{tier.price}</Text>
                <Text style={styles.priceSub}>{tier.priceSub}</Text>
              </View>
            </View>

            {tier.features.map((f, i) => (
              <View key={i} style={styles.featureRow}>
                <Text style={[styles.featureCheck, { color: tier.disabled ? colors.textTertiary : tier.color }]}>
                  {tier.disabled ? "•" : "✓"}
                </Text>
                <Text style={styles.featureText}>{f}</Text>
              </View>
            ))}

            <TouchableOpacity
              onPress={() => handleUpgrade(tier)}
              style={[styles.cta, {
                backgroundColor: tier.disabled ? colors.bgElevated : tier.color + "20",
                borderColor: tier.disabled ? colors.border : tier.color + "40",
                opacity: tier.disabled ? 0.6 : 1,
              }]}
              disabled={tier.disabled}
            >
              <Text style={[styles.ctaText, { color: tier.disabled ? colors.textTertiary : tier.color }]}>
                {tier.cta}
              </Text>
            </TouchableOpacity>
          </TouchableOpacity>
        ))}

        <Text style={styles.legalNote}>
          All plans include a 14-day free trial. Cancel anytime.
          Billing is managed by Stripe — no hidden fees.
          Live trading requires a funded Alpaca account.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bgSecondary },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: spacing.lg, paddingVertical: spacing.md,
    borderBottomWidth: 1, borderBottomColor: colors.border },
  closeBtn:  { padding: spacing.xs },
  closeText: { fontSize: 18, color: colors.textTertiary },
  title:     { fontFamily: typography.heading, fontSize: 20, color: colors.textPrimary },
  subtitle:  { fontFamily: typography.body, fontSize: 13, color: colors.textSecondary,
    textAlign: "center", marginBottom: spacing.xl, lineHeight: 20 },

  tierCard: { backgroundColor: colors.bgPrimary, borderRadius: radius.xxl,
    padding: spacing.xl, marginBottom: spacing.lg, borderWidth: 1,
    borderColor: colors.border, position: "relative" },
  badge: { position: "absolute", top: -10, right: spacing.xl,
    paddingHorizontal: spacing.md, paddingVertical: 3, borderRadius: radius.full,
    borderWidth: 1 },
  badgeText: { fontFamily: typography.mono, fontSize: 9, fontWeight: "700", letterSpacing: 1 },

  tierHeader: { flexDirection: "row", justifyContent: "space-between",
    alignItems: "flex-end", marginBottom: spacing.lg },
  tierName: { fontFamily: typography.heading, fontSize: 22 },
  priceRow: { flexDirection: "row", alignItems: "flex-end", gap: 4 },
  price:    { fontFamily: typography.heading, fontSize: 28, color: colors.textPrimary },
  priceSub: { fontFamily: typography.body, fontSize: 12, color: colors.textTertiary,
    marginBottom: 4 },

  featureRow: { flexDirection: "row", gap: spacing.sm, marginBottom: spacing.sm,
    alignItems: "flex-start" },
  featureCheck: { fontFamily: typography.mono, fontSize: 12, width: 16, marginTop: 1 },
  featureText:  { flex: 1, fontFamily: typography.body, fontSize: 13,
    color: colors.textSecondary, lineHeight: 18 },

  cta: { marginTop: spacing.lg, padding: spacing.md, borderRadius: radius.xl,
    alignItems: "center", borderWidth: 1 },
  ctaText: { fontFamily: typography.headingMd, fontSize: 14 },

  legalNote: { fontFamily: typography.body, fontSize: 11, color: colors.textTertiary,
    textAlign: "center", lineHeight: 18, marginTop: spacing.sm },
});
