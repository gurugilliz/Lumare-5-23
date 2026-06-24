import React from "react";
import { NavigationContainer } from "@react-navigation/native";
import { createStackNavigator } from "@react-navigation/stack";
import { colors } from "@theme";
import { BottomTabNavigator } from "./BottomTabNavigator";
import { AssetDetailScreen }   from "../screens/AssetDetailScreen";
import { OrderTicketScreen }   from "../screens/OrderTicketScreen";
import { RiskWarRoomScreen }   from "../screens/RiskWarRoomScreen";
import { StrategyMarketScreen } from "../screens/StrategyMarketScreen";
import { UpgradeScreen }       from "../screens/UpgradeScreen";
import { SettingsScreen }      from "../screens/SettingsScreen";
import type { RootStackParamList } from "./types";

const Stack = createStackNavigator<RootStackParamList>();

export function RootNavigator() {
  return (
    <NavigationContainer
      theme={{
        dark: true,
        colors: {
          primary:    colors.profit,
          background: colors.bgPrimary,
          card:       colors.bgSecondary,
          text:       colors.textPrimary,
          border:     colors.border,
          notification: colors.profit,
        },
        fonts: {
          regular: { fontFamily: "SpaceGrotesk-Medium", fontWeight: "400" },
          medium:  { fontFamily: "SpaceGrotesk-Bold",   fontWeight: "600" },
          bold:    { fontFamily: "SpaceGrotesk-Bold",   fontWeight: "700" },
          heavy:   { fontFamily: "SpaceGrotesk-Bold",   fontWeight: "800" },
        },
      }}
    >
      <Stack.Navigator
        screenOptions={{
          headerShown: false,
          cardStyle: { backgroundColor: colors.bgPrimary },
          presentation: "card",
        }}
      >
        <Stack.Screen name="Tabs"           component={BottomTabNavigator} />
        <Stack.Screen name="AssetDetail"    component={AssetDetailScreen}
          options={{ presentation: "card" }} />
        <Stack.Screen name="OrderTicket"    component={OrderTicketScreen}
          options={{ presentation: "modal", cardStyle: { backgroundColor: "transparent" } }} />
        <Stack.Screen name="RiskWarRoom"    component={RiskWarRoomScreen} />
        <Stack.Screen name="StrategyMarket" component={StrategyMarketScreen} />
        <Stack.Screen name="Upgrade"        component={UpgradeScreen}
          options={{ presentation: "modal" }} />
        <Stack.Screen name="Settings"       component={SettingsScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
