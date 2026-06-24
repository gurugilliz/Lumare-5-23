import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { colors, spacing, radius, typography } from "@theme";

interface Props {
  activities: any[];
}

export function ActivityFeed({ activities }: Props) {
  if (!activities?.length) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyTitle}>No activity yet</Text>
        <Text style={styles.emptySubtitle}>Start the bot to see live trade events</Text>
      </View>
    );
  }

  return (
    <View>
      {activities.slice(0, 8).map((a: any, i) => (
        <View key={i} style={styles.row}>
          <View style={[styles.dot, {
            backgroundColor: a.type === "signal" ? colors.info :
              a.type === "trade" ? colors.profit : colors.textTertiary
          }]} />
          <View style={{ flex: 1 }}>
            <Text style={styles.message}>{a.message ?? a.description ?? "Activity"}</Text>
            <Text style={styles.time}>{a.timestamp ? new Date(a.timestamp).toLocaleTimeString() : "—"}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { backgroundColor: colors.bgSecondary, borderRadius: radius.xl,
    padding: spacing.xl, alignItems: "center", borderWidth: 1, borderColor: colors.border },
  emptyTitle: { fontFamily: typography.headingMd, fontSize: 14, color: colors.textSecondary, marginBottom: 4 },
  emptySubtitle: { fontFamily: typography.mono, fontSize: 11, color: colors.textTertiary },
  row: { flexDirection: "row", gap: spacing.sm, paddingVertical: spacing.sm,
    borderBottomWidth: 1, borderBottomColor: colors.border, alignItems: "flex-start" },
  dot: { width: 7, height: 7, borderRadius: 4, marginTop: 4 },
  message: { fontFamily: typography.body, fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  time: { fontFamily: typography.mono, fontSize: 10, color: colors.textTertiary, marginTop: 2 },
});
