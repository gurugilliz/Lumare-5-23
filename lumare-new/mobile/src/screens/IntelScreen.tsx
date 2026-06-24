/**
 * Intel Screen — signal analysis for any asset.
 * Score gauge + 7 expandable analysis cards + re-run button.
 */
import React, { useState, useCallback } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, TextInput,
  ActivityIndicator, StyleSheet, FlatList,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { api, type SignalScore } from "@api";
import { colors, spacing, radius, scoreColor, scoreBadge, regimeColor, typography } from "@theme";
import { ScoreGauge }     from "../components/common/ScoreGauge";
import { SignalCard }      from "../components/common/SignalCard";
import { AIAssistant }    from "../components/common/AIAssistant";
import { SymbolSearch }   from "../components/common/SymbolSearch";

const TRENDING = ["SPY","QQQ","NVDA","AAPL","TSLA","META","BTCUSDT","AMZN"];

const ANALYSIS_TABS = [
  { key: "signal",    label: "Signal" },
  { key: "trend",     label: "Trend" },
  { key: "momentum",  label: "Momentum" },
  { key: "structure", label: "Structure" },
  { key: "flow",      label: "Flow" },
  { key: "macro",     label: "Macro" },
  { key: "why",       label: "Why?" },
] as const;

export function IntelScreen() {
  const [symbol, setSymbol]     = useState("");
  const [loading, setLoading]   = useState(false);
  const [signal, setSignal]     = useState<SignalScore | null>(null);
  const [activeTab, setActiveTab] = useState<string>("signal");
  const [direction, setDirection] = useState<"long" | "short">("long");

  const analyze = useCallback(async (sym: string) => {
    if (!sym.trim()) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setSignal(null);
    setLoading(true);
    const result = await api.score(sym.toUpperCase(), direction);
    if (result?.signal) setSignal(result.signal);
    setLoading(false);
  }, [direction]);

  const score = signal?.composite_score ?? 0;
  const regime = signal?.regime;
  const tier   = signal?.eligibility_tier;
  const comps  = signal?.component_scores ?? {};

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{ paddingBottom: 120 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.title}>Intel</Text>
          <Text style={styles.subtitle}>Signal analysis — any asset, any timeframe</Text>
        </View>

        {/* Symbol search */}
        <View style={styles.searchRow}>
          <SymbolSearch
            value={symbol}
            onChangeText={setSymbol}
            onSelect={(sym) => { setSymbol(sym); analyze(sym); }}
            placeholder="Enter any ticker — SPY, NVDA, BTC..."
          />
          <TouchableOpacity
            onPress={() => analyze(symbol)}
            style={[styles.analyzeBtn, !symbol.trim() && { opacity: 0.4 }]}
            disabled={!symbol.trim() || loading}
          >
            <Text style={styles.analyzeBtnText}>Analyze</Text>
          </TouchableOpacity>
        </View>

        {/* Direction toggle */}
        <View style={styles.dirRow}>
          {(["long", "short"] as const).map(d => (
            <TouchableOpacity
              key={d}
              onPress={() => { setDirection(d); if (symbol) analyze(symbol); }}
              style={[styles.dirBtn, direction === d && styles.dirBtnActive]}
            >
              <Text style={[styles.dirLabel, direction === d && { color: colors.textPrimary }]}>
                {d === "long" ? "▲ Long" : "▼ Short"}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Trending quick picks */}
        {!signal && !loading && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
                      style={{ paddingHorizontal: spacing.lg, marginBottom: spacing.lg }}>
            {TRENDING.map(s => (
              <TouchableOpacity key={s} onPress={() => { setSymbol(s); analyze(s); }}
                style={styles.trendChip}>
                <Text style={styles.trendChipText}>{s}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        )}

        {/* Loading */}
        {loading && (
          <View style={styles.loadingBox}>
            <ActivityIndicator color={colors.profit} size="large" />
            <Text style={styles.loadingText}>Running 5-engine analysis on {symbol}…</Text>
            <Text style={styles.loadingSubtext}>Trend · Momentum · Structure · Flow · Macro</Text>
          </View>
        )}

        {/* Results */}
        {signal && !loading && (
          <>
            {/* Score gauge + tier */}
            <View style={styles.gaugeSection}>
              <ScoreGauge score={score} size={160} />
              <View style={styles.gaugeMeta}>
                <View style={[styles.tierBadge, { borderColor: scoreColor(score) + "40",
                  backgroundColor: scoreColor(score) + "15" }]}>
                  <Text style={[styles.tierText, { color: scoreColor(score) }]}>
                    {scoreBadge(score)}
                  </Text>
                </View>
                {regime && (
                  <View style={[styles.regimeBadge, { borderColor: regimeColor(regime) + "40",
                    backgroundColor: regimeColor(regime) + "15" }]}>
                    <Text style={[styles.regimeText, { color: regimeColor(regime) }]}>
                      {regime}
                    </Text>
                  </View>
                )}
                {tier === "NO_TRADE" && (
                  <Text style={styles.noTrade}>Score {score.toFixed(0)} — below threshold</Text>
                )}
                {tier === "ELEVATED" && (
                  <Text style={[styles.noTrade, { color: colors.profit }]}>ELEVATED — high conviction</Text>
                )}
              </View>
            </View>

            {/* Trade levels */}
            {signal.entry_price && (
              <View style={styles.levelsCard}>
                <Text style={styles.levelsTitle}>Trade Levels</Text>
                <View style={styles.levelsRow}>
                  <View style={styles.levelItem}>
                    <Text style={styles.levelLabel}>ENTRY</Text>
                    <Text style={styles.levelValue}>${signal.entry_price?.toFixed(2)}</Text>
                  </View>
                  <View style={styles.levelItem}>
                    <Text style={[styles.levelLabel, { color: colors.loss }]}>STOP</Text>
                    <Text style={[styles.levelValue, { color: colors.loss }]}>
                      ${signal.stop_price?.toFixed(2)}
                    </Text>
                  </View>
                  <View style={styles.levelItem}>
                    <Text style={[styles.levelLabel, { color: colors.profit }]}>TARGET</Text>
                    <Text style={[styles.levelValue, { color: colors.profit }]}>
                      ${signal.target_price?.toFixed(2)}
                    </Text>
                  </View>
                  <View style={styles.levelItem}>
                    <Text style={styles.levelLabel}>R:R</Text>
                    <Text style={styles.levelValue}>{signal.r_r_ratio?.toFixed(1)}:1</Text>
                  </View>
                </View>
              </View>
            )}

            {/* Analysis tabs */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
                        style={styles.analysisTabs}
                        contentContainerStyle={{ paddingHorizontal: spacing.lg, gap: 4 }}>
              {ANALYSIS_TABS.map(t => (
                <TouchableOpacity
                  key={t.key}
                  onPress={() => setActiveTab(t.key)}
                  style={[styles.analysisTab, activeTab === t.key && styles.analysisTabActive]}
                >
                  <Text style={[styles.analysisTabLabel,
                    activeTab === t.key && styles.analysisTabLabelActive]}>
                    {t.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            {/* Signal card content */}
            <View style={{ paddingHorizontal: spacing.lg }}>
              {activeTab === "signal" && (
                <SignalCard signal={signal} />
              )}
              {activeTab !== "signal" && activeTab !== "why" && comps[activeTab] && (
                <View style={styles.engineCard}>
                  <View style={styles.engineScoreRow}>
                    <Text style={styles.engineName}>{activeTab.toUpperCase()}</Text>
                    <Text style={[styles.engineScore, { color: scoreColor(comps[activeTab].raw_score) }]}>
                      {comps[activeTab].raw_score.toFixed(0)} / 100
                    </Text>
                  </View>
                  <View style={styles.engineBar}>
                    <View style={[styles.engineBarFill, {
                      width: `${comps[activeTab].raw_score}%` as any,
                      backgroundColor: scoreColor(comps[activeTab].raw_score),
                    }]} />
                  </View>
                  <Text style={styles.engineConf}>
                    Confidence: {(comps[activeTab].confidence * 100).toFixed(0)}%
                  </Text>
                  {comps[activeTab].signals.map((s: string, i: number) => (
                    <View key={i} style={styles.signalTag}>
                      <Text style={styles.signalTagText}>{s.replace(/_/g, " ")}</Text>
                    </View>
                  ))}
                </View>
              )}
              {activeTab === "why" && signal.explanation && (
                <View style={styles.engineCard}>
                  <Text style={styles.explanationText}>{signal.explanation}</Text>
                </View>
              )}
            </View>

            {/* Re-run button */}
            <TouchableOpacity onPress={() => analyze(symbol)} style={styles.rerunBtn}>
              <Text style={styles.rerunText}>↺ Re-run Analysis</Text>
            </TouchableOpacity>
          </>
        )}
      </ScrollView>

      <AIAssistant context={`intel:${symbol}`} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:     { flex: 1, backgroundColor: colors.bgPrimary },
  scroll:   { flex: 1 },
  header:   { paddingHorizontal: spacing.lg, paddingTop: spacing.xl, paddingBottom: spacing.md },
  title:    { fontFamily: typography.heading, fontSize: 28, color: colors.textPrimary },
  subtitle: { fontFamily: typography.body, fontSize: 13, color: colors.textTertiary, marginTop: 4 },

  searchRow: { flexDirection: "row", gap: spacing.sm, paddingHorizontal: spacing.lg, marginBottom: spacing.sm },
  analyzeBtn: { backgroundColor: `${colors.profit}20`, borderRadius: radius.lg,
    paddingHorizontal: spacing.xl, justifyContent: "center",
    borderWidth: 1, borderColor: `${colors.profit}30` },
  analyzeBtnText: { fontFamily: typography.headingMd, fontSize: 13, color: colors.profit },

  dirRow: { flexDirection: "row", paddingHorizontal: spacing.lg, gap: spacing.sm, marginBottom: spacing.lg },
  dirBtn: { paddingHorizontal: spacing.lg, paddingVertical: spacing.xs + 2, borderRadius: radius.md,
    backgroundColor: colors.bgSecondary, borderWidth: 1, borderColor: colors.border },
  dirBtnActive: { backgroundColor: colors.bgElevated, borderColor: colors.borderLight },
  dirLabel: { fontFamily: typography.mono, fontSize: 12, color: colors.textTertiary },

  trendChip: { backgroundColor: colors.bgSecondary, borderRadius: radius.md,
    paddingHorizontal: spacing.md, paddingVertical: spacing.xs + 2, marginRight: spacing.sm,
    borderWidth: 1, borderColor: colors.border },
  trendChipText: { fontFamily: typography.mono, fontSize: 12, color: colors.textSecondary },

  loadingBox: { alignItems: "center", paddingVertical: spacing.xxxl, gap: spacing.md },
  loadingText: { fontFamily: typography.headingMd, fontSize: 14, color: colors.textSecondary },
  loadingSubtext: { fontFamily: typography.mono, fontSize: 11, color: colors.textTertiary },

  gaugeSection: { alignItems: "center", paddingVertical: spacing.xl },
  gaugeMeta: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, justifyContent: "center", marginTop: spacing.md },
  tierBadge: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.full, borderWidth: 1 },
  tierText: { fontFamily: typography.mono, fontSize: 11, fontWeight: "700", letterSpacing: 1 },
  regimeBadge: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.full, borderWidth: 1 },
  regimeText: { fontFamily: typography.mono, fontSize: 11, letterSpacing: 1 },
  noTrade: { fontFamily: typography.mono, fontSize: 11, color: colors.textTertiary },

  levelsCard: { marginHorizontal: spacing.lg, backgroundColor: colors.bgSecondary,
    borderRadius: radius.xl, padding: spacing.lg, marginBottom: spacing.lg,
    borderWidth: 1, borderColor: colors.border },
  levelsTitle: { fontFamily: typography.headingMd, fontSize: 11, color: colors.textTertiary,
    textTransform: "uppercase", letterSpacing: 1, marginBottom: spacing.sm },
  levelsRow: { flexDirection: "row", justifyContent: "space-between" },
  levelItem: { alignItems: "center" },
  levelLabel: { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    textTransform: "uppercase", letterSpacing: 1, marginBottom: 2 },
  levelValue: { fontFamily: typography.mono, fontSize: 15, color: colors.textPrimary, fontWeight: "700" },

  analysisTabs: { marginBottom: spacing.lg },
  analysisTab: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs + 2, borderRadius: radius.md },
  analysisTabActive: { backgroundColor: colors.bgElevated },
  analysisTabLabel:  { fontFamily: typography.headingMd, fontSize: 12, color: colors.textTertiary },
  analysisTabLabelActive: { color: colors.textPrimary },

  engineCard: { backgroundColor: colors.bgSecondary, borderRadius: radius.xl,
    padding: spacing.lg, borderWidth: 1, borderColor: colors.border, gap: spacing.sm },
  engineScoreRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  engineName: { fontFamily: typography.mono, fontSize: 11, color: colors.textTertiary,
    textTransform: "uppercase", letterSpacing: 1.5 },
  engineScore: { fontFamily: typography.mono, fontSize: 20, fontWeight: "700" },
  engineBar: { height: 4, backgroundColor: colors.bgElevated, borderRadius: 2, overflow: "hidden" },
  engineBarFill: { height: 4, borderRadius: 2 },
  engineConf: { fontFamily: typography.mono, fontSize: 11, color: colors.textTertiary },
  signalTag: { backgroundColor: colors.bgElevated, borderRadius: radius.sm,
    paddingHorizontal: spacing.sm, paddingVertical: 3, alignSelf: "flex-start" },
  signalTagText: { fontFamily: typography.mono, fontSize: 10, color: colors.textSecondary },
  explanationText: { fontFamily: typography.body, fontSize: 13, color: colors.textSecondary,
    lineHeight: 20 },

  rerunBtn: { marginHorizontal: spacing.lg, marginTop: spacing.xl, paddingVertical: spacing.lg,
    backgroundColor: colors.bgSecondary, borderRadius: radius.xl, alignItems: "center",
    borderWidth: 1, borderColor: colors.border },
  rerunText: { fontFamily: typography.headingMd, fontSize: 13, color: colors.textTertiary },
});
