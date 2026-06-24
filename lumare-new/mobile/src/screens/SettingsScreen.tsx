import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { colors, typography } from "@theme";
import { login, logout, isLoggedIn } from "../lib/api";

export function SettingsScreen() {
  const nav = useNavigation<any>();
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    isLoggedIn().then(setLoggedIn);
  }, []);

  const handleLogin = async () => {
    if (!email.trim() || !password) {
      setError("Email and password required");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await login(email.trim().toLowerCase(), password);
    setBusy(false);
    if (result.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setLoggedIn(true);
      setPassword("");
    } else {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(result.error ?? "Login failed");
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    await logout();
    setBusy(false);
    setLoggedIn(false);
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bgPrimary }} edges={["top"]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => nav.goBack()}>
          <Text style={styles.back}>‹</Text>
        </TouchableOpacity>
        <Text style={styles.title}>Settings</Text>
      </View>

      <View style={{ padding: 20, gap: 24 }}>
        {/* ─── Account ───────────────────────────────────── */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>ACCOUNT</Text>
          {loggedIn === null ? (
            <ActivityIndicator color={colors.textSecondary} />
          ) : loggedIn ? (
            <View style={{ gap: 12 }}>
              <Text style={styles.bodyText}>
                Signed in — orders and bot actions are authorized from this device.
              </Text>
              <TouchableOpacity style={styles.buttonSecondary} onPress={handleLogout} disabled={busy}>
                <Text style={styles.buttonSecondaryText}>{busy ? "Signing out…" : "Sign out"}</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              <Text style={styles.bodyText}>
                Sign in to place paper orders and manage alerts. Market data and
                analysis stay available without an account.
              </Text>
              <TextInput
                style={styles.input}
                placeholder="Email"
                placeholderTextColor={colors.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                value={email}
                onChangeText={setEmail}
              />
              <TextInput
                style={styles.input}
                placeholder="Password"
                placeholderTextColor={colors.textTertiary}
                secureTextEntry
                value={password}
                onChangeText={setPassword}
              />
              {error && <Text style={styles.errorText}>{error}</Text>}
              <TouchableOpacity style={styles.button} onPress={handleLogin} disabled={busy}>
                {busy ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.buttonText}>Sign in</Text>
                )}
              </TouchableOpacity>
            </View>
          )}
        </View>

        {/* ─── Build info ────────────────────────────────── */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>BUILD</Text>
          <Text style={styles.monoText}>
            v1.0.0 · Railway API · Paper Mode Active · LUMARE_ALLOW_LIVE=0
          </Text>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1,
    borderBottomColor: colors.border },
  back: { fontSize: 20, color: colors.textSecondary },
  title: { fontFamily: typography.heading, fontSize: 20, color: colors.textPrimary },
  section: { gap: 10 },
  sectionLabel: { fontFamily: typography.mono, fontSize: 10, letterSpacing: 2,
    color: colors.textTertiary },
  bodyText: { fontFamily: typography.body, fontSize: 13, lineHeight: 19,
    color: colors.textSecondary },
  monoText: { fontFamily: typography.mono, fontSize: 12, color: colors.textTertiary },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 10,
    paddingHorizontal: 14, paddingVertical: 12, fontSize: 14,
    color: colors.textPrimary, backgroundColor: colors.bgCard },
  button: { backgroundColor: colors.profit, borderRadius: 10,
    paddingVertical: 13, alignItems: "center" },
  buttonText: { fontFamily: typography.heading, fontSize: 14, color: "#fff",
    fontWeight: "600" },
  buttonSecondary: { borderWidth: 1, borderColor: colors.border, borderRadius: 10,
    paddingVertical: 12, alignItems: "center" },
  buttonSecondaryText: { fontFamily: typography.body, fontSize: 14,
    color: colors.textSecondary },
  errorText: { fontFamily: typography.body, fontSize: 12, color: "#e05252" },
});
