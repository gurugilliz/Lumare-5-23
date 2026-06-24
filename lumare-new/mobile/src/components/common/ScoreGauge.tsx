/**
 * ScoreGauge — SVG arc gauge, 0-100, matching the web Intel tab.
 */
import React from "react";
import { View, Text } from "react-native";
import Svg, { Path, Circle } from "react-native-svg";
import { colors, scoreColor, scoreBadge, typography } from "@theme";

interface Props {
  score: number;
  size?: number;
}

export function ScoreGauge({ score, size = 160 }: Props) {
  const r = size * 0.4;
  const cx = size / 2;
  const cy = size / 2;
  const strokeWidth = size * 0.055;
  const color = scoreColor(score);

  // Arc from -140° to +140° (280° total)
  const startAngle = -220;
  const totalArc   = 260;
  const filledArc  = (score / 100) * totalArc;

  function polarToXY(angleDeg: number, radius: number) {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) };
  }

  function arcPath(startDeg: number, endDeg: number, radius: number) {
    const s = polarToXY(startDeg, radius);
    const e = polarToXY(endDeg, radius);
    const large = endDeg - startDeg > 180 ? 1 : 0;
    return `M ${s.x} ${s.y} A ${radius} ${radius} 0 ${large} 1 ${e.x} ${e.y}`;
  }

  const bgPath  = arcPath(startAngle, startAngle + totalArc, r);
  const fillEnd = startAngle + filledArc;
  const fgPath  = score > 0 ? arcPath(startAngle, fillEnd, r) : "";

  return (
    <View style={{ alignItems: "center" }}>
      <Svg width={size} height={size}>
        {/* Background track */}
        <Path d={bgPath} stroke={colors.bgElevated} strokeWidth={strokeWidth}
          fill="none" strokeLinecap="round" />
        {/* Filled arc */}
        {fgPath ? (
          <Path d={fgPath} stroke={color} strokeWidth={strokeWidth}
            fill="none" strokeLinecap="round" />
        ) : null}
        {/* Center score */}
      </Svg>
      {/* Center text overlay — positioned over the SVG */}
      <View style={{ position: "absolute", top: 0, left: 0, width: size, height: size,
        alignItems: "center", justifyContent: "center" }}>
        <Text style={{ fontFamily: "SpaceGrotesk-Bold", fontSize: size * 0.28,
          color: color, lineHeight: size * 0.3 }}>
          {score.toFixed(0)}
        </Text>
        <Text style={{ fontFamily: "SpaceMono-Regular", fontSize: size * 0.065,
          color: colors.textTertiary, letterSpacing: 1.5 }}>
          / 100
        </Text>
      </View>
    </View>
  );
}
