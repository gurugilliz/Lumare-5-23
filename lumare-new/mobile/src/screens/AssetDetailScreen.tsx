/**
 * Asset Detail — full-bleed chart + Intel tabs + order ticket.
 * Pushed from any watchlist tap, screener, or search.
 */
import React, { useState, useEffect } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet, Dimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import * as Haptics from "expo-haptics";
import { useNavigation, useRoute } from "@react-navigation/native";
import { api, type SignalScore } from "@api";
import { colors, spacing, radius, scoreColor, scoreBadge, changeColor, typography } from "@theme";
import type { AssetDetailProps } from "../navigation/types";

const { height } = Dimensions.get("window");
const CHART_HEIGHT = height * 0.38;

const INTERVALS = ["1m","5m","15m","1H","4H","1D","1W"];

export function AssetDetailScreen() {
  const nav    = useNavigation<any>();
  const route  = useRoute<AssetDetailProps["route"]>();
  const { symbol } = route.params;

  const [interval, setInterval] = useState("1H");
  const [tab, setTab]           = useState<"chart" | "intel" | "trade">("chart");
  const [signal, setSignal]     = useState<SignalScore | null>(null);
  const [signalLoading, setSignalLoading] = useState(false);
  const [price, setPrice]       = useState<number | null>(null);
  const [change, setChange]     = useState<number | null>(null);

  useEffect(() => {
    api.prices([symbol]).then(d => {
      const p = d?.prices?.[0];
      if (p) { setPrice(p.price); setChange(p.change_24h); }
    });
  }, [symbol]);

  const loadIntel = async () => {
    setSignalLoading(true);
    const r = await api.score(symbol, "long");
    if (r?.signal) setSignal(r.signal);
    setSignalLoading(false);
  };

  useEffect(() => { if (tab === "intel") loadIntel(); }, [tab]);

  // TradingView chart HTML
  const tvHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
  <style>
    body, html { margin: 0; padding: 0; background: #080808; overflow: hidden; }
    #chart { width: 100vw; height: 100vh; }
  </style>
</head>
<body>
  <div class="tradingview-widget-container" id="chart">
    <div id="tv_chart_container"></div>
    <script type="text/javascript" src="https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js" async>
      {
        "autosize": true,
        "symbol": "${symbol.includes("USDT") ? symbol.replace("USDT","") + "USD" : symbol}",
        "interval": "${interval}",
        "timezone": "America/New_York",
        "theme": "dark",
        "style": "1",
        "locale": "en",
        "hide_top_toolbar": false,
        "hide_legend": false,
        "save_image": false,
        "backgroundColor": "rgba(8,8,8,1)",
        "gridColor": "rgba(30,30,30,0.6)",
        "withdateranges": false,
        "allow_symbol_change": false
      }
    </script>
  </div>
</body>
</html>`;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => nav.goBack()} style={styles.backBtn}>
          <Text style={styles.backText}>‹ Back</Text>
        </TouchableOpacity>
        <View style={styles.symbolInfo}>
          <Text style={styles.symbol}>{symbol}</Text>
          {price != null && (
            <Text style={styles.price}>${price.toLocaleString(undefined, { maximumFractionDigits: 2 })}</Text>
          )}
          {change != null && (
            <Text style={[styles.change, { color: changeColor(change) }]}>
              {change >= 0 ? "+" : ""}{change.toFixed(2)}%
            </Text>
          )}
        </View>
        {/* Trade button */}
        <TouchableOpacity
          onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            nav.navigate("OrderTicket", { symbol, prefillScore: signal?.composite_score }); }}
          style={styles.tradeBtn}
        >
          <Text style={styles.tradeBtnText}>Trade</Text>
        </TouchableOpacity>
      </View>

      {/* Tab selector */}
      <View style={styles.tabs}>
        {(["chart","intel","trade"] as const).map(t => (
          <TouchableOpacity key={t} onPress={() => setTab(t)}
            style={[styles.tabBtn, tab === t && styles.tabBtnActive]}>
            <Text style={[styles.tabLabel, tab === t && styles.tabLabelActive]}>
              {t === "intel" ? "Intel" : t === "chart" ? "Chart" : "Order"}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Chart */}
      {tab === "chart" && (
        <View style={{ flex: 1 }}>
          {/* Interval tabs */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
                      style={styles.intervalBar}
                      contentContainerStyle={{ paddingHorizontal: spacing.lg, gap: 4 }}>
            {INTERVALS.map(iv => (
              <TouchableOpacity key={iv} onPress={() => setInterval(iv)}
                style={[styles.ivBtn, interval === iv && styles.ivBtnActive]}>
                <Text style={[styles.ivLabel, interval === iv && styles.ivLabelActive]}>{iv}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
          <WebView
            source={{ html: tvHtml }}
            style={{ flex: 1, backgroundColor: colors.bgPrimary }}
            scrollEnabled={false}
            javaScriptEnabled
            domStorageEnabled
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
          />
        </View>
      )}

      {/* Intel */}
      {tab === "intel" && (
        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 100 }}
          showsVerticalScrollIndicator={false}>
          {signalLoading ? (
            <View style={styles.loadingBox}>
              <Text style={styles.loadingText}>Analyzing {symbol}…</Text>
            </View>
          ) : signal ? (
            <>
              <View style={styles.scoreRow}>
                <Text style={[styles.bigScore, { color: scoreColor(signal.composite_score) }]}>
                  {signal.composite_score.toFixed(0)}
                </Text>
                <View>
                  <Text style={[styles.scoreBadge, { color: scoreColor(signal.composite_score) }]}>
                    {scoreBadge(signal.composite_score)}
                  </Text>
                  <Text style={styles.regimeLabel}>{signal.regime}</Text>
                </View>
              </View>
              {signal.entry_price && (
                <View style={styles.levelsRow}>
                  <LevelPill label="Entry" value={`$${signal.entry_price.toFixed(2)}`} />
                  <LevelPill label="Stop" value={`$${signal.stop_price?.toFixed(2) ?? "--"}`} color={colors.loss} />
                  <LevelPill label="Target" value={`$${signal.target_price?.toFixed(2) ?? "--"}`} color={colors.profit} />
                  <LevelPill label="R:R" value={`${signal.r_r_ratio?.toFixed(1)}:1`} />
                </View>
              )}
              {signal.explanation && (
                <View style={styles.explanationCard}>
                  <Text style={styles.explanationText}>{signal.explanation}</Text>
                </View>
              )}
              {/* Pre-fill trade button when score >= 65 */}
              {signal.composite_score >= 65 && (
                <TouchableOpacity
                  onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
                    nav.navigate("OrderTicket", {
                      symbol,
                      prefillScore: signal.composite_score,
                      prefillDirection: signal.direction as any,
                    }); }}
                  style={styles.preFillBtn}
                >
                  <Text style={styles.preFillText}>
                    ⚡ Signal qualifies — pre-fill order for {symbol}
                  </Text>
                </TouchableOpacity>
              )}
            </>
          ) : (
            <TouchableOpacity onPress={loadIntel} style={styles.analyzeBtn}>
              <Text style={styles.analyzeBtnText}>Run Intel Analysis</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      )}

      {/* Order */}
      {tab === "trade" && (
        <View style={{ flex: 1, padding: spacing.lg }}>
          <TouchableOpacity
            onPress={() => nav.navigate("OrderTicket", { symbol })}
            style={styles.openTicketBtn}
          >
            <Text style={styles.openTicketText}>Open Order Ticket</Text>
          </TouchableOpacity>
        </View>
      )}
    </SafeAreaView>
  );
}

function LevelPill({ label, value, color = colors.textPrimary }: {
  label: string; value: string; color?: string;
}) {
  return (
    <View style={{ alignItems: "center", flex: 1 }}>
      <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 9, color: colors.textTertiary,
        textTransform: "uppercase", letterSpacing: 1 }}>{label}</Text>
      <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: 14, color, fontWeight: "700", marginTop: 2 }}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: colors.bgPrimary },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm, gap: spacing.sm },
  backBtn: { paddingVertical: spacing.xs, paddingRight: spacing.sm },
  backText: { fontFamily: typography.headingMd, fontSize: 16, color: colors.textSecondary },
  symbolInfo: { flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  symbol: { fontFamily: typography.heading, fontSize: 18, color: colors.textPrimary },
  price:  { fontFamily: typography.mono, fontSize: 16, color: colors.textPrimary },
  change: { fontFamily: typography.mono, fontSize: 13 },
  tradeBtn: { backgroundColor: `${colors.profit}20`, paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs + 2, borderRadius: radius.full, borderWidth: 1,
    borderColor: `${colors.profit}30` },
  tradeBtnText: { fontFamily: typography.headingMd, fontSize: 12, color: colors.profit },

  tabs: { flexDirection: "row", paddingHorizontal: spacing.lg, gap: 4,
    marginBottom: spacing.xs, borderBottomWidth: 1, borderBottomColor: colors.border },
  tabBtn:      { flex: 1, alignItems: "center", paddingVertical: spacing.sm },
  tabBtnActive:{ borderBottomWidth: 2, borderBottomColor: colors.profit },
  tabLabel:      { fontFamily: typography.headingMd, fontSize: 12, color: colors.textTertiary },
  tabLabelActive:{ color: colors.textPrimary },

  intervalBar: { paddingVertical: spacing.xs, borderBottomWidth: 1,
    borderBottomColor: colors.border, maxHeight: 36 },
  ivBtn:      { paddingHorizontal: spacing.sm + 2, paddingVertical: spacing.xs,
    borderRadius: radius.sm },
  ivBtnActive:{ backgroundColor: colors.bgElevated },
  ivLabel:    { fontFamily: typography.mono, fontSize: 11, color: colors.textTertiary },
  ivLabelActive: { color: colors.textPrimary },

  loadingBox:  { paddingVertical: spacing.xxxl, alignItems: "center" },
  loadingText: { fontFamily: typography.headingMd, fontSize: 13, color: colors.textTertiary },

  scoreRow: { flexDirection: "row", alignItems: "center", gap: spacing.lg,
    marginBottom: spacing.lg },
  bigScore: { fontFamily: typography.heading, fontSize: 72, lineHeight: 80 },
  scoreBadge: { fontFamily: typography.mono, fontSize: 16, fontWeight: "700", letterSpacing: 1 },
  regimeLabel:{ fontFamily: typography.mono, fontSize: 12, color: colors.textTertiary, marginTop: 4 },
  levelsRow: { flexDirection: "row", backgroundColor: colors.bgSecondary,
    borderRadius: radius.xl, padding: spacing.lg, marginBottom: spacing.md,
    borderWidth: 1, borderColor: colors.border },
  explanationCard: { backgroundColor: colors.bgSecondary, borderRadius: radius.xl,
    padding: spacing.lg, borderWidth: 1, borderColor: colors.border },
  explanationText: { fontFamily: typography.body, fontSize: 13, color: colors.textSecondary,
    lineHeight: 20 },
  preFillBtn: { marginTop: spacing.lg, backgroundColor: `${colors.profit}15`,
    borderRadius: radius.xl, padding: spacing.lg, alignItems: "center",
    borderWidth: 1, borderColor: `${colors.profit}30` },
  preFillText: { fontFamily: typography.headingMd, fontSize: 13, color: colors.profit },
  analyzeBtn: { padding: spacing.xl, backgroundColor: colors.bgSecondary,
    borderRadius: radius.xl, alignItems: "center", borderWidth: 1, borderColor: colors.border },
  analyzeBtnText: { fontFamily: typography.headingMd, fontSize: 14, color: colors.textSecondary },
  openTicketBtn: { padding: spacing.xl, backgroundColor: colors.bgSecondary,
    borderRadius: radius.xl, alignItems: "center", borderWidth: 1, borderColor: colors.border },
  openTicketText: { fontFamily: typography.headingMd, fontSize: 14, color: colors.textPrimary },
});
