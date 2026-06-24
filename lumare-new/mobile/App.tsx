/**
 * Lumare Mobile App — production-grade React Native + Expo
 * Architecture: Expo SDK 52, React Navigation 6, Zustand state
 * API: same Railway FastAPI backend as the web platform
 */
import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, Platform } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import * as Font from "expo-font";
import * as Notifications from "expo-notifications";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { RootNavigator } from "./src/navigation/RootNavigator";
import { colors } from "./src/theme";

// Keep splash visible until fonts + setup complete
SplashScreen.preventAutoHideAsync();

// Notification handler — show alert + badge + sound
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

export default function App() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    async function prepare() {
      try {
        // Load custom fonts
        await Font.loadAsync({
          "SpaceGrotesk-Medium": require("./assets/fonts/SpaceGrotesk-Medium.ttf"),
          "SpaceGrotesk-Bold":   require("./assets/fonts/SpaceGrotesk-Bold.ttf"),
          "SpaceMono-Regular":   require("./assets/fonts/SpaceMono-Regular.ttf"),
        });
        // Request notification permissions (non-blocking)
        await Notifications.requestPermissionsAsync().catch(() => {});
      } catch (e) {
        console.warn("App prepare error:", e);
      } finally {
        setReady(true);
        SplashScreen.hideAsync();
      }
    }
    prepare();
  }, []);

  if (!ready) {
    return (
      <View style={styles.splash}>
        <Text style={styles.splashText}>LUMARE</Text>
        <Text style={styles.splashSub}>Capital Intelligence</Text>
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style="light" backgroundColor={colors.bgPrimary} />
        <RootNavigator />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  splash: {
    flex: 1,
    backgroundColor: colors.bgPrimary,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  splashText: {
    fontSize: 36,
    fontWeight: "800",
    color: colors.textPrimary,
    letterSpacing: 8,
  },
  splashSub: {
    fontSize: 11,
    color: colors.textTertiary,
    letterSpacing: 3,
    textTransform: "uppercase",
  },
});
