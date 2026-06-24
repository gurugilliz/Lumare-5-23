/**
 * Macro Screen — regime, economic indicators, events calendar, Yield Compass.
 */
import React, { useEffect, useState } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, RefreshControl, StyleSheet,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Calendar from "expo-calendar";
import * as Haptics from "expo-haptics";
import { api, type MacroIndicator, type RegimeData } from "@api";
import { colors, spacing, radius, regimeColor, typography } from "@theme";
import { RegimeCard } from "../components/common/RegimeCard";
import { AIAssistant } from "../components/common/AIAssistant";

// Upcoming macro events (pulled from backend calendar endpoint)
interface MacroEvent {
  date: string;
  event: string;
  importance: "high" | "medium" | "low";
  forecast?: string;
  previous?: string;
}

export function MacroScreen() {
  const [refreshing, setRefreshing] = useState(false);
  const [regime, setRegime]         = useState<RegimeData | null>(null);
  const [indicators, setIndicators] = useState<MacroIndicator[]>([]);
  const [events, setEvents]         = useState<MacroEvent[]>([]);

  const fetchAll = async () => {
    const [regimeData, macroData, eventsData] = await Promise.all([
      api.regime("SPY"),
      api.macro(),
      api.apiFetch?.("/api/macro/events?days=30") ?? null,
    ]);
    if (regimeData) setRegime(regimeData);
    if (macroData?.indicators) setIndicators(macroData.indicators);
    if ((eventsData as any)?.events) setEvents((eventsData as any).events);
  };

  useEffect(() => { fetchAll(); }, []);

  const onRefresh = async () => { setRefreshing(true); await fetchAll(); setRefreshing(false); };

  const addToCalendar = async (event: MacroEvent) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const { status } = await Calendar.requestCalendarPermissionsAsync();
    if (status !== "granted") return;
    const cals = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
    const def = cals.find(c => c.allowsModifications) ?? cals[0];
    if (!def) return;
    const start = new Date(event.date);
    start.setHours(8, 30, 0);
    const end = new Date(start);
    end.setHours(9, 0, 0);
    await Calendar.createEventAsync(def.id, {
      title:    `📊 ${event.event}`,
      startDate: start,
      endDate:   end,
      notes:     `Lumare Macro Event\nForecast: ${event.forecast ?? "—"}\nPrevious: ${event.previous ?? "—"}`,
      alarms: [{ relativeOffset: -60 }],
    });
  };

  const rateIndicators = indicators.filter(i => i.category === "Rates");
  const inflationInds  = indicators.filter(i => i.category === "Inflation");
  const laborInds      = indicators.filter(i => i.category === "Labor");
  const liquidityInds  = indicators.filter(i => i.category === "Liquidity");

  // Yield Compass logic — from Blake's macro playbook
  const fed_rate = indicators.find(i => i.key === "fed_funds")?.value;
  const t10 = indicators.find(i => i.key === "treasury_10y")?.value;
  const t2  = indicators.find(i => i.key === "treasury_2y")?.value;
  const spread = t10 != null && t2 != null ? t10 - t2 : null;
  const yieldSignal = spread != null
    ? spread < -0.1 ? "INVERTED — risk of recession, defensive posture"
    : spread < 0.3  ? "FLAT — range-bound, cautious"
    : "NORMAL — expansion bias, risk-on"
    : null;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{ paddingBottom: 120 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh}
            tintColor={colors.textTertiary} />
        }
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Text style={styles.title}>Macro</Text>
        </View>

        {/* Regime Card */}
        <View style={{ paddingHorizontal: spacing.lg, marginBottom: spacing.lg }}>
          <RegimeCard regime={regime} expanded />
        </View>

        {/* ── Yield Compass ── */}
        {yieldSignal && (
          <View style={styles.compassCard}>
            <Text style={styles.compassTitle}>⊕ YIELD COMPASS</Text>
            <Text style={styles.goldenRule}>
              Real yields control direction. Yields ↓ = everything pumps. Yields ↑ = everything dumps.
            </Text>
            <View style={styles.compassRow}>
              <View style={styles.compassItem}>
                <Text style={styles.compassLabel}>2Y YIELD</Text>
                <Text style={styles.compassValue}>{t2?.toFixed(2) ?? "--"}%</Text>
              </View>
              <View style={styles.compassItem}>
                <Text style={styles.compassLabel}>10Y YIELD</Text>
                <Text style={styles.compassValue}>{t10?.toFixed(2) ?? "--"}%</Text>
              </View>
              <View style={styles.compassItem}>
                <Text style={styles.compassLabel}>SPREAD</Text>
                <Text style={[styles.compassValue, {
                  color: spread != null && spread < 0 ? colors.warning : colors.profit
                }]}>
                  {spread != null ? `${spread >= 0 ? "+" : ""}${(spread * 100).toFixed(0)}bps` : "--"}
                </Text>
              </View>
            </View>
            <View style={styles.signalBox}>
              <Text style={styles.signalBoxText}>{yieldSignal}</Text>
            </View>
          </View>
        )}

        {/* Key Indicators */}
        {[
          { title: "Rates",    data: rateIndicators },
          { title: "Inflation",data: inflationInds },
          { title: "Labor",    data: laborInds },
          { title: "Liquidity",data: liquidityInds },
        ].filter(g => g.data.length > 0).map(group => (
          <View key={group.title} style={styles.groupSection}>
            <Text style={styles.groupTitle}>{group.title.toUpperCase()}</Text>
            <View style={styles.indGrid}>
              {group.data.map(ind => (
                <View key={ind.key} style={styles.indCard}>
                  <Text style={styles.indLabel}>{ind.label}</Text>
                  <Text style={styles.indValue}>
                    {ind.value != null
                      ? `${ind.value.toFixed(ind.unit === "bps" ? 0 : 2)}${ind.unit}`
                      : "--"}
                  </Text>
                  <Text style={styles.indSource}>{ind.source ?? "est."}</Text>
                </View>
              ))}
            </View>
          </View>
        ))}

        {/* Events Calendar */}
        {events.length > 0 && (
          <View style={styles.eventsSection}>
            <Text style={styles.groupTitle}>UPCOMING EVENTS</Text>
            {events.map((ev, i) => (
              <View key={i} style={styles.eventRow}>
                <View style={[styles.importanceDot, {
                  backgroundColor: ev.importance === "high" ? colors.loss
                    : ev.importance === "medium" ? colors.warning : colors.textTertiary
                }]} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.eventName}>{ev.event}</Text>
                  <Text style={styles.eventDate}>{ev.date}</Text>
                </View>
                <TouchableOpacity onPress={() => addToCalendar(ev)} style={styles.calBtn}>
                  <Text style={styles.calBtnText}>+ Cal</Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      <AIAssistant context="macro" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: colors.bgPrimary },
  scroll: { flex: 1 },
  header: { paddingHorizontal: spacing.lg, paddingTop: spacing.xl, paddingBottom: spacing.md },
  title:  { fontFamily: typography.heading, fontSize: 28, color: colors.textPrimary },

  compassCard: { marginHorizontal: spacing.lg, marginBottom: spacing.lg,
    backgroundColor: "#0a0c06", borderRadius: radius.xl, padding: spacing.lg,
    borderWidth: 1, borderColor: "#2a3a1a" },
  compassTitle: { fontFamily: typography.mono, fontSize: 10, color: colors.profit,
    letterSpacing: 2, marginBottom: spacing.sm },
  goldenRule: { fontFamily: typography.body, fontSize: 12, color: colors.textSecondary,
    lineHeight: 18, marginBottom: spacing.md },
  compassRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: spacing.md },
  compassItem: { alignItems: "center" },
  compassLabel: { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    textTransform: "uppercase", letterSpacing: 1 },
  compassValue: { fontFamily: typography.mono, fontSize: 18, color: colors.textPrimary,
    fontWeight: "700", marginTop: 2 },
  signalBox: { backgroundColor: colors.bgElevated, borderRadius: radius.md,
    padding: spacing.sm, marginTop: spacing.xs },
  signalBoxText: { fontFamily: typography.mono, fontSize: 11, color: colors.textSecondary },

  groupSection: { paddingHorizontal: spacing.lg, marginBottom: spacing.xl },
  groupTitle: { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    textTransform: "uppercase", letterSpacing: 2, marginBottom: spacing.sm },
  indGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  indCard: { flex: 1, minWidth: "45%", backgroundColor: colors.bgSecondary,
    borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.border },
  indLabel: { fontFamily: typography.body, fontSize: 12, color: colors.textSecondary, marginBottom: 2 },
  indValue: { fontFamily: typography.mono, fontSize: 20, color: colors.textPrimary, fontWeight: "700" },
  indSource: { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary, marginTop: 2 },

  eventsSection: { paddingHorizontal: spacing.lg, marginBottom: spacing.xl },
  eventRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm,
    paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
  importanceDot: { width: 8, height: 8, borderRadius: 4 },
  eventName: { fontFamily: typography.headingMd, fontSize: 13, color: colors.textPrimary },
  eventDate: { fontFamily: typography.mono, fontSize: 10, color: colors.textTertiary, marginTop: 2 },
  calBtn: { backgroundColor: colors.bgElevated, borderRadius: radius.sm,
    paddingHorizontal: spacing.sm, paddingVertical: 3 },
  calBtnText: { fontFamily: typography.mono, fontSize: 10, color: colors.textSecondary },
});
