/**
 * Order Ticket — bottom-sheet style modal.
 * Paper/live toggle (live is flag-gated), signal pre-fill, confirm step.
 */
import React, { useState } from "react";
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  ScrollView, Alert, KeyboardAvoidingView, Platform,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { useNavigation, useRoute } from "@react-navigation/native";
import { colors, spacing, radius, typography } from "@theme";
import type { OrderTicketProps } from "../navigation/types";

const LIVE_TRADING_ENABLED = false; // COMPLIANCE: never flip without legal sign-off

export function OrderTicketScreen() {
  const nav   = useNavigation<any>();
  const route = useRoute<OrderTicketProps["route"]>();
  const { symbol, prefillScore, prefillDirection } = route.params;

  const [mode, setMode]         = useState<"paper" | "live">("paper");
  const [direction, setDirection]= useState<"buy" | "sell">(
    prefillDirection === "short" ? "sell" : "buy");
  const [quantity, setQuantity] = useState("10");
  const [orderType, setOrderType] = useState<"market" | "limit">("market");
  const [limitPrice, setLimitPrice] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async () => {
    if (mode === "live" && !LIVE_TRADING_ENABLED) {
      Alert.alert(
        "Live Trading Disabled",
        "Live trading requires a funded Alpaca account and regulatory clearance. Set LUMARE_ALLOW_LIVE=1 in Railway to enable.",
        [{ text: "OK" }]
      );
      return;
    }

    if (!confirmed) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
      Alert.alert(
        "Confirm Order",
        `${direction.toUpperCase()} ${quantity} × ${symbol}\n${orderType === "limit" ? `Limit: $${limitPrice}` : "Market order"}\nMode: ${mode.toUpperCase()}`,
        [
          { text: "Cancel", style: "cancel" },
          { text: "Confirm", onPress: () => { setConfirmed(true); executeOrder(); } },
        ]
      );
      return;
    }
  };

  const executeOrder = async () => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    // Paper order — submit to API
    setSubmitted(true);
  };

  if (submitted) {
    return (
      <SafeAreaView style={[styles.safe, { justifyContent: "center", alignItems: "center" }]}>
        <Text style={styles.successIcon}>✓</Text>
        <Text style={styles.successTitle}>Order Placed</Text>
        <Text style={styles.successSub}>
          {direction.toUpperCase()} {quantity} × {symbol} (PAPER)
        </Text>
        <TouchableOpacity onPress={() => nav.goBack()} style={styles.doneBtn}>
          <Text style={styles.doneBtnText}>Done</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <View style={styles.sheet}>
          {/* Handle */}
          <View style={styles.handle} />

          <ScrollView showsVerticalScrollIndicator={false}>
            <View style={styles.header}>
              <Text style={styles.title}>Order Ticket</Text>
              <Text style={styles.symbol}>{symbol}</Text>
              <TouchableOpacity onPress={() => nav.goBack()} style={styles.closeBtn}>
                <Text style={styles.closeText}>✕</Text>
              </TouchableOpacity>
            </View>

            {/* Signal pre-fill notice */}
            {prefillScore != null && prefillScore >= 65 && (
              <View style={styles.signalNotice}>
                <Text style={styles.signalNoticeText}>
                  ⚡ Signal score {prefillScore.toFixed(0)} — direction pre-filled from Intel
                </Text>
              </View>
            )}

            {/* Mode toggle */}
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>MODE</Text>
              <View style={styles.modeRow}>
                <TouchableOpacity
                  onPress={() => setMode("paper")}
                  style={[styles.modeBtn, mode === "paper" && styles.modeBtnActive]}
                >
                  <Text style={[styles.modeBtnText, mode === "paper" && { color: colors.textPrimary }]}>
                    PAPER
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => {
                    if (!LIVE_TRADING_ENABLED) {
                      Alert.alert("Live Disabled", "Contact support to enable live trading.");
                      return;
                    }
                    setMode("live");
                  }}
                  style={[styles.modeBtn, mode === "live" && styles.modeBtnLive,
                    !LIVE_TRADING_ENABLED && { opacity: 0.4 }]}
                >
                  <Text style={[styles.modeBtnText, mode === "live" && { color: colors.loss }]}>
                    LIVE 🔒
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Direction */}
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>DIRECTION</Text>
              <View style={styles.dirRow}>
                {(["buy","sell"] as const).map(d => (
                  <TouchableOpacity
                    key={d}
                    onPress={() => setDirection(d)}
                    style={[styles.dirBtn, {
                      backgroundColor: direction === d
                        ? d === "buy" ? `${colors.profit}20` : `${colors.loss}20`
                        : colors.bgSecondary,
                      borderColor: direction === d
                        ? d === "buy" ? `${colors.profit}40` : `${colors.loss}40`
                        : colors.border,
                    }]}
                  >
                    <Text style={[styles.dirBtnText, {
                      color: direction === d
                        ? d === "buy" ? colors.profit : colors.loss
                        : colors.textTertiary
                    }]}>
                      {d === "buy" ? "▲ BUY / LONG" : "▼ SELL / SHORT"}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            {/* Quantity */}
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>QUANTITY</Text>
              <TextInput
                value={quantity}
                onChangeText={setQuantity}
                keyboardType="numeric"
                style={styles.input}
                placeholderTextColor={colors.textTertiary}
              />
            </View>

            {/* Order type */}
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>ORDER TYPE</Text>
              <View style={styles.modeRow}>
                {(["market","limit"] as const).map(ot => (
                  <TouchableOpacity key={ot} onPress={() => setOrderType(ot)}
                    style={[styles.modeBtn, orderType === ot && styles.modeBtnActive]}>
                    <Text style={[styles.modeBtnText, orderType === ot && { color: colors.textPrimary }]}>
                      {ot.toUpperCase()}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            {orderType === "limit" && (
              <View style={styles.section}>
                <Text style={styles.sectionLabel}>LIMIT PRICE</Text>
                <TextInput
                  value={limitPrice}
                  onChangeText={setLimitPrice}
                  keyboardType="decimal-pad"
                  placeholder="0.00"
                  placeholderTextColor={colors.textTertiary}
                  style={styles.input}
                />
              </View>
            )}

            {/* Submit */}
            <TouchableOpacity onPress={handleSubmit} style={[styles.submitBtn, {
              backgroundColor: direction === "buy" ? `${colors.profit}20` : `${colors.loss}20`,
              borderColor: direction === "buy" ? `${colors.profit}40` : `${colors.loss}40`,
            }]}>
              <Text style={[styles.submitBtnText, {
                color: direction === "buy" ? colors.profit : colors.loss
              }]}>
                {direction === "buy" ? "▲" : "▼"} {direction.toUpperCase()} {quantity} {symbol}
                {mode === "paper" ? " (PAPER)" : " (LIVE)"}
              </Text>
            </TouchableOpacity>

            <Text style={styles.disclaimer}>
              {mode === "paper"
                ? "Paper trading — no real money at risk."
                : "⚠ LIVE trading — real money, real risk. Verify before submitting."}
            </Text>
          </ScrollView>
        </View>
      </SafeAreaView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  safe:  { flex: 1, backgroundColor: "rgba(0,0,0,0.7)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.bgSecondary, borderTopLeftRadius: radius.xxl,
    borderTopRightRadius: radius.xxl, padding: spacing.lg, maxHeight: "90%",
    borderTopWidth: 1, borderColor: colors.border },
  handle: { width: 40, height: 4, backgroundColor: colors.bgElevated, borderRadius: 2,
    alignSelf: "center", marginBottom: spacing.lg },
  header: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginBottom: spacing.lg },
  title:  { fontFamily: typography.heading, fontSize: 20, color: colors.textPrimary, flex: 1 },
  symbol: { fontFamily: typography.mono, fontSize: 16, color: colors.textSecondary },
  closeBtn: { padding: spacing.xs },
  closeText:{ fontFamily: typography.body, fontSize: 18, color: colors.textTertiary },

  signalNotice: { backgroundColor: `${colors.profit}10`, borderRadius: radius.lg,
    padding: spacing.sm, marginBottom: spacing.lg, borderWidth: 1,
    borderColor: `${colors.profit}20` },
  signalNoticeText: { fontFamily: typography.mono, fontSize: 11, color: colors.profit },

  section:      { marginBottom: spacing.lg },
  sectionLabel: { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    textTransform: "uppercase", letterSpacing: 2, marginBottom: spacing.sm },
  modeRow: { flexDirection: "row", gap: spacing.sm },
  modeBtn: { flex: 1, padding: spacing.sm + 2, backgroundColor: colors.bgPrimary,
    borderRadius: radius.lg, alignItems: "center", borderWidth: 1, borderColor: colors.border },
  modeBtnActive: { backgroundColor: colors.bgElevated, borderColor: colors.borderLight },
  modeBtnLive:   { backgroundColor: `${colors.loss}10`, borderColor: `${colors.loss}30` },
  modeBtnText:   { fontFamily: typography.mono, fontSize: 12, color: colors.textTertiary },
  dirRow: { gap: spacing.sm },
  dirBtn: { padding: spacing.md, borderRadius: radius.lg, alignItems: "center",
    borderWidth: 1, marginBottom: spacing.xs },
  dirBtnText: { fontFamily: typography.headingMd, fontSize: 14 },
  input: { fontFamily: typography.mono, fontSize: 20, color: colors.textPrimary,
    backgroundColor: colors.bgPrimary, borderRadius: radius.lg,
    paddingHorizontal: spacing.md, paddingVertical: spacing.sm + 2,
    borderWidth: 1, borderColor: colors.border },
  submitBtn: { padding: spacing.lg, borderRadius: radius.xl, alignItems: "center",
    borderWidth: 1, marginBottom: spacing.md },
  submitBtnText: { fontFamily: typography.heading, fontSize: 16 },
  disclaimer: { fontFamily: typography.mono, fontSize: 10, color: colors.textTertiary,
    textAlign: "center", marginBottom: spacing.xxl },

  successIcon: { fontSize: 64, textAlign: "center", marginBottom: spacing.lg },
  successTitle:{ fontFamily: typography.heading, fontSize: 28, color: colors.profit, textAlign: "center" },
  successSub:  { fontFamily: typography.mono, fontSize: 14, color: colors.textSecondary,
    textAlign: "center", marginTop: spacing.sm },
  doneBtn: { marginTop: spacing.xxl, backgroundColor: colors.bgSecondary,
    paddingHorizontal: spacing.xxxl, paddingVertical: spacing.md,
    borderRadius: radius.xl, borderWidth: 1, borderColor: colors.border },
  doneBtnText: { fontFamily: typography.headingMd, fontSize: 14, color: colors.textPrimary },
});
