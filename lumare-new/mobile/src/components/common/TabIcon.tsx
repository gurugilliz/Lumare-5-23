import React from "react";
import { View, StyleSheet } from "react-native";
import Svg, { Path, Rect, Circle, Line, Polyline } from "react-native-svg";

interface Props {
  route: string;
  focused: boolean;
  color: string;
}

export function TabIcon({ route, focused, color }: Props) {
  const size = 22;
  const sw = focused ? 2 : 1.5;

  switch (route) {
    case "Home":
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path d="M3 9.5L12 3l9 6.5V20a1 1 0 01-1 1H5a1 1 0 01-1-1V9.5z"
            stroke={color} strokeWidth={sw} strokeLinejoin="round" />
          <Path d="M9 21V12h6v9" stroke={color} strokeWidth={sw} strokeLinejoin="round" />
        </Svg>
      );
    case "Markets":
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Polyline points="2,17 8,11 13,16 22,7"
            stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />
          <Line x1="19" y1="7" x2="22" y2="7" stroke={color} strokeWidth={sw} strokeLinecap="round" />
          <Line x1="22" y1="7" x2="22" y2="10" stroke={color} strokeWidth={sw} strokeLinecap="round" />
        </Svg>
      );
    case "Intel":
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx="11" cy="11" r="8" stroke={color} strokeWidth={sw} />
          <Line x1="21" y1="21" x2="16.65" y2="16.65"
            stroke={color} strokeWidth={sw} strokeLinecap="round" />
        </Svg>
      );
    case "Macro":
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx="12" cy="12" r="10" stroke={color} strokeWidth={sw} />
          <Path d="M2 12h20M12 2a15.3 15.3 0 010 20M12 2a15.3 15.3 0 000 20"
            stroke={color} strokeWidth={sw} strokeLinecap="round" />
        </Svg>
      );
    case "Profile":
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx="12" cy="8" r="4" stroke={color} strokeWidth={sw} />
          <Path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"
            stroke={color} strokeWidth={sw} strokeLinecap="round" />
        </Svg>
      );
    default:
      return <View style={{ width: size, height: size }} />;
  }
}
