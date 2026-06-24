/**
 * Risk War Room — stress tests, VaR, correlation matrix.
 */
import React, { useState } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet, ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import { apiFetch } from "@api";
import { colors, spacing, radius, typography, changeColor } from "@theme";

const SCENARIOS = [
  { id: "2008_gfc",      label: "2008 Crisis",  icon: "💥", description: "Global Financial Crisis — Lehman collapse, -55% peak-to-trough" },
  { id: "2020_covid",    label: "COVID Crash",  icon: "🦠", description: "March 2020 — 34% crash in 33 days, fastest bear market ever" },
  { id: "2022_bear",     label: "2022 Bear",    icon: "📉", description: "Fed tightening, inflation spike — S&P -25%, Nasdaq -33%" },
  { id: "oil_shock",     label: "Oil Shock",    icon: "🛢️", description: "Sudden -40% oil price move — energy sector impact" },
  { id: "rate_shock_3pct", label: "Rate +3%",   icon: "📈", description: "Sudden 300bps rate rise — duration hit on bonds and growth stocks" },
  { id: "banking_crisis", label: "Bank Run",    icon: "🏦", description: "Regional banking panic — SVB-style contagion" },
];

export function RiskWarRoomScreen() {
  const nav = useNavigation<any>();
  const [activeScenario, setActiveScenario] = useState<string | null>(null);
  const [results, setResults]               = useState<any>(null);
  const [loading, setLoading]               = useState(false);
  const [riskMetrics, setRiskMetrics]       = useState<any>(null);

  React.useEffect(() => {
    apiFetch("/api/risk/metrics").then((d: any) => { if (d) setRiskMetrics(d); });
  }, []);

  const runStressTest = async (scenario: string) => {
    setActiveScenario(scenario);
    setLoading(true);
    const r = await apiFetch<any>(`/api/risk/stress-test?scenario=${scenario}`);
    setResults(r);
    setLoading(false);
  };

  const scenarioResult = SCENARIOS.find(s => s.id === activeScenario);

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => nav.goBack()} style={styles.backBtn}>
          <Text style={styles.backText}>‹</Text>
        </TouchableOpacity>
        <Text style={styles.title}>Risk War Room</Text>
      </View>

      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 100 }}
        showsVerticalScrollIndicator={false}>

        {/* Live Risk */}
        {riskMetrics && (
          <View style={styles.metricsGrid}>
            {[
              { label: "Portfolio Heat", value: riskMetrics.portfolio_heat != null ? `${(riskMetrics.portfolio_heat * 100).toFixed(1)}%` : "--", max: "20%" },
              { label: "VaR 95%", value: riskMetrics.var_95 != null ? `$${Math.abs(riskMetrics.var_95).toFixed(0)}` : "--" },
              { label: "Max Drawdown", value: riskMetrics.max_drawdown != null ? `${(riskMetrics.max_drawdown * 100).toFixed(1)}%` : "--" },
              { label: "Sharpe", value: riskMetrics.sharpe?.toFixed(2) ?? "--" },
            ].map(m => (
              <View key={m.label} style={styles.metricCard}>
                <Text style={styles.metricLabel}>{m.label}</Text>
                <Text style={styles.metricValue}>{m.value}</Text>
                {m.max && <Text style={styles.metricMax}>Limit: {m.max}</Text>}
              </View>
            ))}
          </View>
        )}

        {/* Stress test scenarios */}
        <Text style={styles.sectionTitle}>Stress Scenarios</Text>
        {SCENARIOS.map(s => (
          <TouchableOpacity
            key={s.id}
            onPress={() => runStressTest(s.id)}
            style={[styles.scenarioCard, activeScenario === s.id && styles.scenarioCardActive]}
          >
            <Text style={styles.scenarioIcon}>{s.icon}</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.scenarioLabel}>{s.label}</Text>
              <Text style={styles.scenarioDesc}>{s.description}</Text>
            </View>
            <Text style={styles.scenarioArrow}>›</Text>
          </TouchableOpacity>
        ))}

        {/* Results */}
        {loading && (
          <View style={{ paddingVertical: spacing.xxl, alignItems: "center" }}>
            <ActivityIndicator color={colors.loss} />
            <Text style={styles.loadingText}>Stress testing portfolio…</Text>
          </View>
        )}

        {results && !loading && (
          <View style={styles.resultsCard}>
            <Text style={styles.resultsTitle}>{scenarioResult?.label} — Results</Text>
            {results.portfolio_impact_pct != null && (
              <Text style={[styles.resultsImpact, {
                color: results.portfolio_impact_pct < 0 ? colors.loss : colors.profit
              }]}>
                {results.portfolio_impact_pct >= 0 ? "+" : ""}
                {results.portfolio_impact_pct.toFixed(1)}% portfolio impact
              </Text>
            )}
            {results.portfolio_impact != null && (
              <Text style={styles.resultsImpactDollar}>
                ${Math.abs(results.portfolio_impact).toLocaleString()} estimated {results.portfolio_impact < 0 ? "loss" : "gain"}
              </Text>
            )}
            <View style={[styles.survivesBadge, {
              backgroundColor: results.survives ? `${colors.profit}15` : `${colors.loss}15`,
              borderColor: results.survives ? `${colors.profit}30` : `${colors.loss}30`,
            }]}>
              <Text style={{ fontFamily: typography.mono, fontSize: 12,
                color: results.survives ? colors.profit : colors.loss }}>
                {results.survives ? "✓ Portfolio survives" : "✗ Circuit breaker triggered"}
              </Text>
            </View>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: colors.bgPrimary },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md, gap: spacing.sm, borderBottomWidth: 1,
    borderBottomColor: colors.border },
  backBtn:  { paddingRight: spacing.sm },
  backText: { fontFamily: typography.headingMd, fontSize: 20, color: colors.textSecondary },
  title:    { fontFamily: typography.heading, fontSize: 22, color: colors.textPrimary },

  metricsGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm,
    marginBottom: spacing.xl },
  metricCard: { flex: 1, minWidth: "45%", backgroundColor: colors.bgSecondary,
    borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.border },
  metricLabel: { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    textTransform: "uppercase", letterSpacing: 1 },
  metricValue: { fontFamily: typography.mono, fontSize: 20, color: colors.textPrimary,
    fontWeight: "700", marginTop: 2 },
  metricMax:   { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary, marginTop: 2 },

  sectionTitle: { fontFamily: typography.headingMd, fontSize: 13, color: colors.textPrimary,
    marginBottom: spacing.sm, textTransform: "uppercase", letterSpacing: 1 },
  scenarioCard: { flexDirection: "row", alignItems: "center", gap: spacing.md,
    backgroundColor: colors.bgSecondary, borderRadius: radius.lg, padding: spacing.md,
    marginBottom: spacing.sm, borderWidth: 1, borderColor: colors.border },
  scenarioCardActive: { borderColor: colors.loss + "60", backgroundColor: colors.loss + "08" },
  scenarioIcon: { fontSize: 24 },
  scenarioLabel: { fontFamily: typography.headingMd, fontSize: 13, color: colors.textPrimary },
  scenarioDesc:  { fontFamily: typography.body, fontSize: 11, color: colors.textTertiary,
    lineHeight: 16, marginTop: 2 },
  scenarioArrow: { fontFamily: typography.body, fontSize: 18, color: colors.textTertiary },

  loadingText: { fontFamily: typography.mono, fontSize: 12, color: colors.textTertiary,
    marginTop: spacing.sm },
  resultsCard: { backgroundColor: colors.bgSecondary, borderRadius: radius.xl,
    padding: spacing.lg, marginTop: spacing.lg, borderWidth: 1, borderColor: colors.border },
  resultsTitle: { fontFamily: typography.headingMd, fontSize: 14, color: colors.textPrimary,
    marginBottom: spacing.md },
  resultsImpact: { fontFamily: typography.heading, fontSize: 36, lineHeight: 40 },
  resultsImpactDollar: { fontFamily: typography.mono, fontSize: 14, color: colors.textSecondary,
    marginTop: 4, marginBottom: spacing.md },
  survivesBadge: { borderRadius: radius.md, padding: spacing.sm, borderWidth: 1,
    alignItems: "center" },
});
