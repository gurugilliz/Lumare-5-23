import React, { useState, useCallback, useRef } from "react";
import {
  View, Text, TextInput, TouchableOpacity, FlatList, StyleSheet,
} from "react-native";
import { colors, spacing, radius, typography } from "@theme";
import { api } from "@api";

interface Props {
  value: string;
  onChangeText: (text: string) => void;
  onSelect: (symbol: string) => void;
  placeholder?: string;
}

interface Result { symbol: string; name: string; type: string; }

export function SymbolSearch({ value, onChangeText, onSelect, placeholder }: Props) {
  const [results, setResults] = useState<Result[]>([]);
  const [open, setOpen]       = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  const search = useCallback((q: string) => {
    onChangeText(q.toUpperCase());
    if (debounce.current) clearTimeout(debounce.current);
    if (!q.trim()) { setResults([]); setOpen(false); return; }
    debounce.current = setTimeout(async () => {
      const d = await api.tickerSearch(q);
      if (d?.results) { setResults(d.results); setOpen(true); }
    }, 250);
  }, [onChangeText]);

  return (
    <View style={{ flex: 1 }}>
      <TextInput
        value={value}
        onChangeText={search}
        placeholder={placeholder ?? "Search any ticker..."}
        placeholderTextColor={colors.textTertiary}
        style={styles.input}
        autoCapitalize="characters"
        onBlur={() => setTimeout(() => setOpen(false), 200)}
      />
      {open && results.length > 0 && (
        <View style={styles.dropdown}>
          <FlatList
            data={results.slice(0, 8)}
            keyExtractor={r => r.symbol}
            renderItem={({ item: r }) => (
              <TouchableOpacity
                onPress={() => { onSelect(r.symbol); setOpen(false); onChangeText(r.symbol); }}
                style={styles.result}
              >
                <Text style={styles.resultSymbol}>{r.symbol}</Text>
                <Text style={styles.resultName} numberOfLines={1}>{r.name}</Text>
                <Text style={styles.resultType}>{r.type}</Text>
              </TouchableOpacity>
            )}
            keyboardShouldPersistTaps="handled"
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  input: { fontFamily: typography.mono, fontSize: 16, color: colors.textPrimary,
    backgroundColor: colors.bgSecondary, borderRadius: radius.lg,
    paddingHorizontal: spacing.md, paddingVertical: spacing.sm + 4,
    borderWidth: 1, borderColor: colors.border },
  dropdown: { position: "absolute", top: 48, left: 0, right: 0, zIndex: 100,
    backgroundColor: colors.bgSecondary, borderRadius: radius.lg,
    borderWidth: 1, borderColor: colors.border, overflow: "hidden",
    shadowColor: "#000", shadowOpacity: 0.5, shadowRadius: 10, elevation: 10 },
  result: { flexDirection: "row", alignItems: "center", gap: spacing.sm,
    paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    borderBottomWidth: 1, borderBottomColor: colors.border },
  resultSymbol: { fontFamily: typography.mono, fontSize: 13, color: colors.textPrimary,
    fontWeight: "700", width: 60 },
  resultName: { flex: 1, fontFamily: typography.body, fontSize: 12, color: colors.textSecondary },
  resultType: { fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    textTransform: "uppercase" },
});
