/**
 * Home Screen — the command center.
 * Net worth, allocation ring, bot status, market pulse, activity feed.
 * Self-interrogation: user understands the full picture in 3 seconds.
 */
import React, { useEffect, useRef, useState } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, RefreshControl,
  Animated, StyleSheet, Dimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { useNavigation } from "@react-navigation/native";
import { api, formatCurrency, formatPct, type PriceData, type RegimeData } from "@api";
import { colors, spacing, radius, regimeColor, changeColor, typography } from "@theme";
import { RegimeCard }    from "../components/common/RegimeCard";
import { PulseTickerBar }from "../components/common/PulseTickerBar";
import { BotStatusCard } from "../components/common/BotStatusCard";
import { ActivityFeed }  from "../components/common/ActivityFeed";
import { AIAssistant }   from "../components/common/AIAssistant";
import { AllocationRing } from "../components/charts/AllocationRing";

const { width } = Dimensions.get("window");

export function HomeScreen() {
  const nav = useNavigation<any>();
  const [refreshing, setRefreshing] = useState(false);
  const [prices, setPrices]         = useState<PriceData[]>([]);
  const [regime, setRegime]         = useState<RegimeData | null>(null);
  const [portfolio, setPortfolio]   = useState<any>(null);
  const [botStreams, setBotStreams]  = useState<any>(null);
  const [activity, setActivity]     = useState<any[]>([]);
  const pulseAnim = useRef(new Animated.Value(0)).current;

  const fetchAll = async () => {
    const [priceData, regimeData, portfolioData, streamData] = await Promise.all([
      api.prices(["SPY", "QQQ", "NVDA", "AAPL", "BTCUSDT", "ETHUSDT", "TSLA", "MSFT"]),
      api.regime("SPY"),
      api.portfolio(),
      api.botStreams(),
    ]);
    if (priceData?.prices) setPrices(priceData.prices);
    if (regimeData) setRegime(regimeData);
    if (portfolioData) setPortfolio(portfolioData);
    if (streamData?.streams) setBotStreams(streamData.streams);
  };

  useEffect(() => {
    fetchAll();
    const interval = setInterval(fetchAll, 15_000);
    return () => clearInterval(interval);
  }, []);

  // Pulse animation for live dot
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1, duration: 1000, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 0, duration: 1000, useNativeDriver: true }),
      ])
    ).start();
  }, [pulseAnim]);

  const onRefresh = async () => {
    setRefreshing(true);
    await fetchAll();
    setRefreshing(false);
  };

  const equity = portfolio?.total_equity;
  const pnl    = portfolio?.total_pnl;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh}
            tintColor={colors.textTertiary} />
        }
        showsVerticalScrollIndicator={false}
      >
        {/* ── Net Worth Header ── */}
        <View style={styles.header}>
          <View style={styles.headerTop}>
            <Text style={styles.greeting}>Lumare</Text>
            <View style={styles.liveRow}>
              <Animated.View style={[styles.liveDot, { opacity: pulseAnim.interpolate({
                inputRange: [0, 1], outputRange: [0.4, 1] }) }]} />
              <Text style={styles.liveLabel}>LIVE</Text>
            </View>
          </View>

          <Text style={styles.netWorth}>
            {equity != null ? formatCurrency(equity) : "Connecting..."}
          </Text>

          <View style={styles.pnlRow}>
            <Text style={[styles.pnl, { color: changeColor(pnl) }]}>
              {pnl != null ? `${pnl >= 0 ? "+" : ""}${formatCurrency(pnl)} today` : "Paper Trading Active"}
            </Text>
            {portfolio?.open_positions > 0 && (
              <View style={styles.positionsBadge}>
                <Text style={styles.positionsText}>{portfolio.open_positions} open</Text>
              </View>
            )}
          </View>
        </View>

        {/* ── Allocation Ring ── */}
        <View style={styles.section}>
          <AllocationRing
            equity={40} crypto={20} fixed={15}
            commodities={10} intl={10} cash={5}
          />
        </View>

        {/* ── Market Pulse ── */}
        <PulseTickerBar prices={prices} />

        {/* ── Regime Card ── */}
        <View style={styles.section}>
          <RegimeCard regime={regime} />
        </View>

        {/* ── Bot Status ── */}
        <View style={styles.section}>
          <BotStatusCard streams={botStreams} onPress={() => nav.navigate("Profile")} />
        </View>

        {/* ── Recent Activity ── */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Recent Activity</Text>
          </View>
          <ActivityFeed activities={activity} />
        </View>

        <View style={{ height: 100 }} />
      </ScrollView>

      {/* ── AI Assistant (persistent) ── */}
      <AIAssistant context="home" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: colors.bgPrimary },
  scroll: { flex: 1 },
  content: { paddingBottom: spacing.xl },

  header: { paddingHorizontal: spacing.lg, paddingTop: spacing.xl, paddingBottom: spacing.lg },
  headerTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: spacing.sm },
  greeting: { fontFamily: typography.headingMd, fontSize: 14, color: colors.textTertiary, letterSpacing: 2, textTransform: "uppercase" },
  liveRow:  { flexDirection: "row", alignItems: "center", gap: 6 },
  liveDot:  { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.profit },
  liveLabel: { fontFamily: typography.mono, fontSize: 9, color: colors.profit, letterSpacing: 1.5 },

  netWorth: { fontFamily: typography.heading, fontSize: 40, color: colors.textPrimary, letterSpacing: -1 },
  pnlRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 4 },
  pnl:    { fontFamily: typography.mono, fontSize: 14 },
  positionsBadge: { backgroundColor: colors.bgElevated, paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.full },
  positionsText:  { fontFamily: typography.mono, fontSize: 10, color: colors.textSecondary },

  section:       { paddingHorizontal: spacing.lg, marginBottom: spacing.lg },
  sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: spacing.sm },
  sectionTitle:  { fontFamily: typography.headingMd, fontSize: 13, color: colors.textPrimary },
});
