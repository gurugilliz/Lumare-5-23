/**
 * Markets Screen — 5 sub-tabs: Watchlist · Options · Flow · Copy · Alpha
 */
import React, { useState, useEffect } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, TextInput,
  FlatList, StyleSheet, Dimensions, ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { api, apiFetch, formatCurrency, formatPct, type PriceData, type OptionContract } from "@api";
import { colors, spacing, radius, changeColor, typography, scoreColor, scoreBadge } from "@theme";
// (Removed 2026-06-10: broken import of nonexistent ../components/charts/Sparkline —
//  the component was never created and the import was unused, failing typecheck.)
import { OptionCard }      from "../components/options/OptionCard";
import { AIAssistant }     from "../components/common/AIAssistant";
import { PriceRow }        from "../components/common/PriceRow";
import { FlowFeed }        from "../components/common/FlowFeed";
import { CopyLeaderboard } from "../components/common/CopyLeaderboard";
import { AlphaFeed }       from "../components/common/AlphaFeed";

type SubTab = "watchlist" | "options" | "flow" | "copy" | "alpha";

const SUB_TABS: { id: SubTab; label: string }[] = [
  { id: "watchlist", label: "Watchlist" },
  { id: "options",   label: "Options" },
  { id: "flow",      label: "Flow" },
  { id: "copy",      label: "Copy" },
  { id: "alpha",     label: "Alpha" },
];

const DEFAULT_WATCHLIST = ["SPY","QQQ","NVDA","AAPL","TSLA","MSFT","META","AMZN","BTCUSDT","ETHUSDT"];

export function MarketsScreen() {
  const nav = useNavigation<any>();
  const [tab, setTab]         = useState<SubTab>("watchlist");
  const [prices, setPrices]   = useState<PriceData[]>([]);
  const [optSymbol, setOptSymbol]   = useState("");
  const [optLoading, setOptLoading] = useState(false);
  const [optData, setOptData]       = useState<any>(null);
  const [optExpStrip, setOptExpStrip] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [filterType, setFilterType]   = useState<"both"|"calls"|"puts">("both");
  const [filterExp, setFilterExp]     = useState<"all"|"thisweek"|"thismonth"|"30-60"|"60-90">("all");
  const activeFilterCount = (filterType !== "both" ? 1 : 0) + (filterExp !== "all" ? 1 : 0);

  useEffect(() => {
    if (tab === "watchlist") {
      api.prices(DEFAULT_WATCHLIST).then(d => { if (d?.prices) setPrices(d.prices); });
      const t = setInterval(() =>
        api.prices(DEFAULT_WATCHLIST).then(d => { if (d?.prices) setPrices(d.prices); }),
      15_000);
      return () => clearInterval(t);
    }
  }, [tab]);

  const analyzeOptions = async (sym: string) => {
    if (!sym.trim()) return;
    setOptLoading(true);
    setOptData(null);
    setOptExpStrip(null);
    // Pass active filters to API
    const params = new URLSearchParams({ bullish: "true" });
    if (filterType !== "both") params.set("type", filterType === "calls" ? "call" : "put");
    if (filterExp !== "all") params.set("exp_range", filterExp);
    const data = await apiFetch<any>(`/api/options/analyze/${sym.toUpperCase()}?${params}`);
    setOptData(data);
    setOptLoading(false);
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      {/* Sub-tab bar */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabBar}
        contentContainerStyle={styles.tabBarContent}
      >
        {SUB_TABS.map(t => (
          <TouchableOpacity
            key={t.id}
            onPress={() => { setTab(t.id); Haptics.selectionAsync(); }}
            style={[styles.tab, tab === t.id && styles.tabActive]}
          >
            <Text style={[styles.tabLabel, tab === t.id && styles.tabLabelActive]}>
              {t.label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* ── Watchlist ── */}
      {tab === "watchlist" && (
        <FlatList
          data={prices}
          keyExtractor={p => p.symbol}
          renderItem={({ item }) => (
            <PriceRow
              price={item}
              onPress={() => nav.navigate("AssetDetail", { symbol: item.symbol })}
            />
          )}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: 100 }}
        />
      )}

      {/* ── Options ── */}
      {tab === "options" && (
        <ScrollView style={styles.scroll} contentContainerStyle={{ paddingBottom: 100 }}>
          {/* Filter bar toggle */}
          <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: spacing.lg, paddingTop: spacing.sm }}>
            <TouchableOpacity onPress={() => setShowFilters(v => !v)}
              style={{ flexDirection: "row", alignItems: "center", gap: 4,
                paddingHorizontal: spacing.sm, paddingVertical: 4,
                backgroundColor: showFilters ? colors.bgElevated : colors.bgSecondary,
                borderRadius: radius.md, borderWidth: 1, borderColor: colors.border }}>
              <Text style={{ fontFamily: typography.mono, fontSize: 10, color: colors.textSecondary }}>
                Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Filter bar */}
          {showFilters && (
            <View style={{ marginHorizontal: spacing.lg, marginTop: spacing.sm,
              backgroundColor: colors.bgSecondary, borderRadius: radius.lg,
              padding: spacing.md, gap: spacing.sm, borderWidth: 1, borderColor: colors.border }}>
              {/* Type filter */}
              <View>
                <Text style={{ fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
                  textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Type</Text>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  {(["both","calls","puts"] as const).map(t => (
                    <TouchableOpacity key={t} onPress={() => setFilterType(t)}
                      style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.sm,
                        backgroundColor: filterType === t ? colors.bgElevated : "transparent",
                        borderWidth: 1, borderColor: filterType === t ? colors.borderLight : colors.border }}>
                      <Text style={{ fontFamily: typography.mono, fontSize: 11,
                        color: filterType === t ? colors.textPrimary : colors.textTertiary,
                        textTransform: "capitalize" }}>{t}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
              {/* Expiration filter */}
              <View>
                <Text style={{ fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
                  textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Expiration</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  {([["all","All"],["thisweek","This Wk"],["thismonth","This Mo"],["30-60","30-60d"],["60-90","60-90d"]] as const).map(([v,l]) => (
                    <TouchableOpacity key={v} onPress={() => setFilterExp(v as any)}
                      style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.sm, marginRight: 6,
                        backgroundColor: filterExp === v ? colors.bgElevated : "transparent",
                        borderWidth: 1, borderColor: filterExp === v ? colors.borderLight : colors.border }}>
                      <Text style={{ fontFamily: typography.mono, fontSize: 11,
                        color: filterExp === v ? colors.textPrimary : colors.textTertiary }}>{l}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>
            </View>
          )}

          {/* Symbol input */}
          <View style={styles.optSearch}>
            <TextInput
              value={optSymbol}
              onChangeText={t => setOptSymbol(t.toUpperCase())}
              onSubmitEditing={() => analyzeOptions(optSymbol)}
              placeholder="NVDA, SPY, AAPL..."
              placeholderTextColor={colors.textTertiary}
              style={styles.optInput}
              autoCapitalize="characters"
              returnKeyType="search"
            />
            <TouchableOpacity
              onPress={() => analyzeOptions(optSymbol)}
              style={styles.optBtn}
              disabled={optLoading}
            >
              {optLoading
                ? <ActivityIndicator color={colors.profit} size="small" />
                : <Text style={styles.optBtnText}>Analyze</Text>
              }
            </TouchableOpacity>
          </View>

          {/* Quick picks */}
          {!optData && !optLoading && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
                        style={{ paddingHorizontal: spacing.lg, marginBottom: spacing.lg }}>
              {["SPY","QQQ","NVDA","AAPL","TSLA","META"].map(s => (
                <TouchableOpacity key={s} onPress={() => { setOptSymbol(s); analyzeOptions(s); }}
                  style={styles.quickPick}>
                  <Text style={styles.quickPickText}>{s}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}

          {/* Options results */}
          {optData && !optData.error && (
            <View style={{ paddingHorizontal: spacing.lg }}>
              {/* Price header */}
              <View style={styles.optHeader}>
                <Text style={styles.optSymbol}>{optData.symbol}</Text>
                <Text style={styles.optPrice}>${optData.current_price?.toFixed(2)}</Text>
              </View>

              {/* Expiration strip */}
              {optData.all_expirations?.length > 0 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false}
                            style={styles.expStrip}>
                  <TouchableOpacity
                    onPress={() => setOptExpStrip(null)}
                    style={[styles.expChip, !optExpStrip && styles.expChipActive]}
                  >
                    <Text style={[styles.expChipText, !optExpStrip && styles.expChipTextActive]}>All</Text>
                  </TouchableOpacity>
                  {optData.all_expirations.map((exp: string) => {
                    const dte = Math.ceil((new Date(exp).getTime() - Date.now()) / 86400000);
                    const isSel = optExpStrip === exp;
                    return (
                      <TouchableOpacity key={exp} onPress={() => setOptExpStrip(exp)}
                        style={[styles.expChip, isSel && styles.expChipActive]}>
                        <Text style={[styles.expChipText, isSel && styles.expChipTextActive]}>
                          {exp.slice(5)}
                        </Text>
                        <Text style={styles.expChipDte}>{dte}d</Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              )}

              {/* Contract buckets */}
              {(["itm_calls","otm_calls","itm_puts","otm_puts"] as const).map(bucket => {
                const contracts: OptionContract[] = optData[bucket] ?? [];
                if (!contracts.length) return null;
                const labels: Record<string, { label: string; color: string }> = {
                  itm_calls: { label: "Best ITM Calls", color: colors.profit },
                  otm_calls: { label: "Best OTM Calls", color: colors.info },
                  itm_puts:  { label: "Best ITM Puts",  color: colors.loss },
                  otm_puts:  { label: "Best OTM Puts",  color: colors.purple },
                };
                return (
                  <View key={bucket} style={{ marginTop: spacing.lg }}>
                    <Text style={[styles.bucketLabel, { color: labels[bucket].color }]}>
                      {labels[bucket].label}
                    </Text>
                    {contracts.map((c, i) => (
                      <OptionCard key={i} contract={c} />
                    ))}
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      )}

      {/* ── Flow ── */}
      {tab === "flow" && <FlowFeed />}

      {/* ── Copy ── */}
      {tab === "copy" && <CopyLeaderboard />}

      {/* ── Alpha ── */}
      {tab === "alpha" && <AlphaFeed />}

      <AIAssistant context="markets" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:    { flex: 1, backgroundColor: colors.bgPrimary },
  scroll:  { flex: 1 },
  tabBar:  { borderBottomColor: colors.border, borderBottomWidth: 1, maxHeight: 44 },
  tabBarContent: { paddingHorizontal: spacing.lg, gap: 4 },
  tab:       { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm + 2, borderRadius: radius.md },
  tabActive: { backgroundColor: colors.bgElevated },
  tabLabel:      { fontFamily: typography.headingMd, fontSize: 12, color: colors.textTertiary },
  tabLabelActive:{ color: colors.textPrimary },

  optSearch: { flexDirection: "row", gap: spacing.sm, paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg },
  optInput: { flex: 1, fontFamily: typography.mono, fontSize: 16, color: colors.textPrimary,
    backgroundColor: colors.bgSecondary, borderRadius: radius.lg, paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 4, borderWidth: 1, borderColor: colors.border },
  optBtn: { backgroundColor: `${colors.profit}20`, borderRadius: radius.lg,
    paddingHorizontal: spacing.xl, paddingVertical: spacing.sm + 4,
    borderWidth: 1, borderColor: `${colors.profit}30`, justifyContent: "center" },
  optBtnText: { fontFamily: typography.headingMd, fontSize: 13, color: colors.profit },

  quickPick: { backgroundColor: colors.bgSecondary, borderRadius: radius.md,
    paddingHorizontal: spacing.md, paddingVertical: spacing.xs + 2,
    marginRight: spacing.sm, borderWidth: 1, borderColor: colors.border },
  quickPickText: { fontFamily: typography.mono, fontSize: 12, color: colors.textSecondary },

  optHeader: { flexDirection: "row", alignItems: "center", gap: spacing.md, marginBottom: spacing.md },
  optSymbol: { fontFamily: typography.heading, fontSize: 24, color: colors.textPrimary },
  optPrice:  { fontFamily: typography.mono, fontSize: 22, color: colors.textPrimary },

  expStrip: { marginBottom: spacing.md },
  expChip:  { alignItems: "center", paddingHorizontal: spacing.md, paddingVertical: spacing.xs + 2,
    marginRight: spacing.sm, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border,
    backgroundColor: colors.bgSecondary },
  expChipActive: { backgroundColor: colors.bgElevated, borderColor: colors.borderLight },
  expChipText:   { fontFamily: typography.mono, fontSize: 11, color: colors.textTertiary },
  expChipTextActive: { color: colors.textPrimary },
  expChipDte: { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary, marginTop: 1 },

  bucketLabel: { fontFamily: typography.headingMd, fontSize: 12, marginBottom: spacing.sm },
});
