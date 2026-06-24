/**
 * Profile Screen — net worth, upgrade CTA, linked accounts, settings.
 */
import React, { useState, useEffect } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, Switch,
  Alert, StyleSheet,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as LocalAuthentication from "expo-local-authentication";
import * as Notifications from "expo-notifications";
import * as Haptics from "expo-haptics";
import { useNavigation } from "@react-navigation/native";
import { api, formatCurrency } from "@api";
import { colors, spacing, radius, typography } from "@theme";
import { AIAssistant } from "../components/common/AIAssistant";

export function ProfileScreen() {
  const nav = useNavigation<any>();
  const [portfolio, setPortfolio]       = useState<any>(null);
  const [biometricEnabled, setBiometric]= useState(false);
  const [notifsEnabled, setNotifs]      = useState(false);
  const [biometricAvail, setBiometricAvail] = useState(false);

  useEffect(() => {
    api.portfolio().then(d => { if (d) setPortfolio(d); });
    LocalAuthentication.hasHardwareAsync().then(setBiometricAvail);
    Notifications.getPermissionsAsync().then(({ status }) =>
      setNotifs(status === "granted"));
  }, []);

  const toggleBiometric = async () => {
    if (!biometricAvail) {
      Alert.alert("Not Available", "Biometric auth is not available on this device.");
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (!biometricEnabled) {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: "Enable Face ID for Lumare",
        fallbackLabel: "Use Passcode",
      });
      if (result.success) setBiometric(true);
    } else {
      setBiometric(false);
    }
  };

  const toggleNotifs = async () => {
    if (!notifsEnabled) {
      const { status } = await Notifications.requestPermissionsAsync();
      setNotifs(status === "granted");
    } else {
      setNotifs(false);
    }
  };

  const equity = portfolio?.total_equity;
  const pnl    = portfolio?.total_pnl;

  const MENU_SECTIONS = [
    {
      title: "Trading",
      items: [
        { label: "Linked Accounts",  icon: "🏦", onPress: () => nav.navigate("LinkedAccounts") },
        { label: "Track Record",     icon: "📊", onPress: () => nav.navigate("TrackRecord") },
        { label: "Risk War Room",    icon: "🛡️", onPress: () => nav.navigate("RiskWarRoom") },
        { label: "Strategy Marketplace", icon: "🏪", onPress: () => nav.navigate("StrategyMarket") },
      ],
    },
    {
      title: "Security",
      items: [
        {
          label: "Face ID / Touch ID",
          icon: "🔒",
          right: <Switch value={biometricEnabled} onValueChange={toggleBiometric}
            trackColor={{ true: colors.profit, false: colors.bgElevated }}
            ios_backgroundColor={colors.bgElevated} />,
          onPress: toggleBiometric,
        },
      ],
    },
    {
      title: "Notifications",
      items: [
        {
          label: "Price Alerts & Signals",
          icon: "🔔",
          right: <Switch value={notifsEnabled} onValueChange={toggleNotifs}
            trackColor={{ true: colors.profit, false: colors.bgElevated }}
            ios_backgroundColor={colors.bgElevated} />,
          onPress: toggleNotifs,
        },
      ],
    },
    {
      title: "Support",
      items: [
        { label: "Settings",   icon: "⚙️", onPress: () => nav.navigate("Settings") },
        { label: "Sign Out",   icon: "↩️", onPress: () => Alert.alert("Sign Out", "Are you sure?") },
      ],
    },
  ];

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScrollView contentContainerStyle={{ paddingBottom: 120 }}
        showsVerticalScrollIndicator={false}>

        {/* Header */}
        <View style={styles.header}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>L</Text>
          </View>
          <Text style={styles.netWorth}>{equity != null ? formatCurrency(equity) : "--"}</Text>
          <Text style={styles.netWorthLabel}>Paper Portfolio</Text>
          {pnl != null && (
            <Text style={[styles.pnl, { color: pnl >= 0 ? colors.profit : colors.loss }]}>
              {pnl >= 0 ? "+" : ""}{formatCurrency(pnl)} total P&L
            </Text>
          )}
        </View>

        {/* Upgrade CTA */}
        <TouchableOpacity
          onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); nav.navigate("Upgrade"); }}
          style={styles.upgradeCTA}
        >
          <View>
            <Text style={styles.upgradePlan}>FREE PLAN</Text>
            <Text style={styles.upgradeText}>Unlock Wealth or Private tier</Text>
          </View>
          <Text style={styles.upgradeArrow}>Upgrade →</Text>
        </TouchableOpacity>

        {/* Menu sections */}
        {MENU_SECTIONS.map(section => (
          <View key={section.title} style={styles.menuSection}>
            <Text style={styles.menuSectionTitle}>{section.title.toUpperCase()}</Text>
            {section.items.map((item, i) => (
              <TouchableOpacity
                key={item.label}
                onPress={item.onPress}
                style={[styles.menuItem,
                  i < section.items.length - 1 && styles.menuItemBorder
                ]}
              >
                <Text style={styles.menuIcon}>{item.icon}</Text>
                <Text style={styles.menuLabel}>{item.label}</Text>
                <View style={styles.menuRight}>
                  {(item as any).right ?? <Text style={styles.menuArrow}>›</Text>}
                </View>
              </TouchableOpacity>
            ))}
          </View>
        ))}

        {/* Version */}
        <Text style={styles.version}>Lumare v1.0.0 · Paper Mode Active</Text>
      </ScrollView>

      <AIAssistant context="profile" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bgPrimary },

  header: { alignItems: "center", paddingVertical: spacing.xxl, paddingHorizontal: spacing.lg },
  avatar: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.bgElevated,
    alignItems: "center", justifyContent: "center", marginBottom: spacing.lg,
    borderWidth: 2, borderColor: colors.profit + "30" },
  avatarText: { fontFamily: typography.heading, fontSize: 30, color: colors.profit },
  netWorth: { fontFamily: typography.heading, fontSize: 36, color: colors.textPrimary, letterSpacing: -1 },
  netWorthLabel: { fontFamily: typography.mono, fontSize: 11, color: colors.textTertiary,
    letterSpacing: 1.5, marginTop: 4 },
  pnl: { fontFamily: typography.mono, fontSize: 14, marginTop: spacing.xs },

  upgradeCTA: { marginHorizontal: spacing.lg, marginBottom: spacing.xl,
    padding: spacing.lg, borderRadius: radius.xl,
    backgroundColor: `${colors.profit}10`, borderWidth: 1,
    borderColor: `${colors.profit}30`, flexDirection: "row",
    justifyContent: "space-between", alignItems: "center" },
  upgradePlan: { fontFamily: typography.mono, fontSize: 9, color: colors.profit,
    letterSpacing: 2, marginBottom: 2 },
  upgradeText: { fontFamily: typography.headingMd, fontSize: 13, color: colors.textPrimary },
  upgradeArrow:{ fontFamily: typography.headingMd, fontSize: 13, color: colors.profit },

  menuSection: { marginHorizontal: spacing.lg, marginBottom: spacing.xl,
    backgroundColor: colors.bgSecondary, borderRadius: radius.xl,
    borderWidth: 1, borderColor: colors.border, overflow: "hidden" },
  menuSectionTitle: { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    letterSpacing: 2, paddingHorizontal: spacing.lg, paddingTop: spacing.md,
    paddingBottom: spacing.xs },
  menuItem: { flexDirection: "row", alignItems: "center", gap: spacing.md,
    paddingHorizontal: spacing.lg, paddingVertical: spacing.md + 2 },
  menuItemBorder: { borderBottomWidth: 1, borderBottomColor: colors.border },
  menuIcon:  { fontSize: 16, width: 24, textAlign: "center" },
  menuLabel: { flex: 1, fontFamily: typography.headingMd, fontSize: 14, color: colors.textPrimary },
  menuRight: { alignItems: "center", justifyContent: "center" },
  menuArrow: { fontFamily: typography.body, fontSize: 18, color: colors.textTertiary },

  version: { textAlign: "center", fontFamily: typography.mono, fontSize: 10,
    color: colors.textTertiary, paddingVertical: spacing.lg },
});
