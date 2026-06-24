import React from "react";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { Platform } from "react-native";
import * as Haptics from "expo-haptics";
import { colors } from "@theme";
import { TabIcon } from "../components/common/TabIcon";
import { HomeScreen }    from "../screens/HomeScreen";
import { MarketsScreen } from "../screens/MarketsScreen";
import { IntelScreen }   from "../screens/IntelScreen";
import { MacroScreen }   from "../screens/MacroScreen";
import { ProfileScreen } from "../screens/ProfileScreen";
import type { TabParamList } from "./types";

const Tab = createBottomTabNavigator<TabParamList>();

export function BottomTabNavigator() {
  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarStyle: {
          backgroundColor: colors.bgSecondary,
          borderTopColor:  colors.border,
          borderTopWidth:  1,
          height: Platform.OS === "ios" ? 84 : 64,
          paddingBottom: Platform.OS === "ios" ? 24 : 8,
          paddingTop: 8,
        },
        tabBarActiveTintColor:   colors.textPrimary,
        tabBarInactiveTintColor: colors.textTertiary,
        tabBarLabelStyle: {
          fontFamily: "SpaceGrotesk-Medium",
          fontSize: 10,
          marginTop: 2,
        },
        tabBarIcon: ({ focused, color }) => (
          <TabIcon route={route.name} focused={focused} color={color} />
        ),
        tabBarPressColor: colors.bgElevated,
      })}
      screenListeners={{
        tabPress: () => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        },
      }}
    >
      <Tab.Screen name="Home"    component={HomeScreen}    options={{ title: "Home" }} />
      <Tab.Screen name="Markets" component={MarketsScreen} options={{ title: "Markets" }} />
      <Tab.Screen name="Intel"   component={IntelScreen}   options={{ title: "Intel" }} />
      <Tab.Screen name="Macro"   component={MacroScreen}   options={{ title: "Macro" }} />
      <Tab.Screen name="Profile" component={ProfileScreen} options={{ title: "Profile" }} />
    </Tab.Navigator>
  );
}
