export default {
  expo: {
    name: "Lumare",
    slug: "lumare",
    version: "1.0.0",
    orientation: "portrait",
    icon: "./assets/icon.png",
    userInterfaceStyle: "dark",
    backgroundColor: "#080808",
    splash: {
      image: "./assets/splash.png",
      resizeMode: "contain",
      backgroundColor: "#080808",
    },
    assetBundlePatterns: ["**/*"],
    ios: {
      supportsTablet: true,
      bundleIdentifier: "io.lumare.app",
      buildNumber: "1",
      infoPlist: {
        NSFaceIDUsageDescription: "Lumare uses Face ID to securely authenticate you.",
        NSCameraUsageDescription: "Lumare uses the camera for biometric authentication.",
        NSUserNotificationsUsageDescription:
          "Lumare sends price alerts, signal notifications, and macro event reminders.",
        NSCalendarsUsageDescription:
          "Lumare adds macro events (FOMC, CPI, NFP) to your calendar.",
      },
    },
    android: {
      adaptiveIcon: {
        foregroundImage: "./assets/adaptive-icon.png",
        backgroundColor: "#080808",
      },
      package: "io.lumare.app",
      versionCode: 1,
      permissions: [
        "USE_BIOMETRIC",
        "USE_FINGERPRINT",
        "RECEIVE_BOOT_COMPLETED",
        "VIBRATE",
        "READ_CALENDAR",
        "WRITE_CALENDAR",
      ],
    },
    web: {
      favicon: "./assets/favicon.png",
      bundler: "metro",
    },
    updates: {
      enabled: false,   // disable EAS Update — no account required for local dev
    },
    plugins: [
      "expo-secure-store",
      "expo-notifications",
      [
        "expo-local-authentication",
        {
          faceIDPermission:
            "Allow Lumare to use Face ID for secure authentication.",
        },
      ],
      [
        "expo-font",
        {
          fonts: [
            "./assets/fonts/SpaceGrotesk-Medium.ttf",
            "./assets/fonts/SpaceGrotesk-Bold.ttf",
            "./assets/fonts/SpaceMono-Regular.ttf",
          ],
        },
      ],
    ],
    experiments: {
      typedRoutes: true,
    },
    extra: {
      eas: {
        projectId: "1b88d999-de5a-4266-9dd8-9f72b1005d83",
      },
    },
  },
};
