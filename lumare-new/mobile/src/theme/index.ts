/**
 * Lumare design system — mirrors the web design token system exactly.
 * Same colors, same font families, same spacing rhythm.
 */

export const colors = {
  // Backgrounds
  bgPrimary:   "#080808",
  bgSecondary: "#111111",
  bgElevated:  "#1a1a1a",
  bgCard:      "#111111",
  bgInput:     "#0a0a0a",

  // Text
  textPrimary:   "#ffffff",
  textSecondary: "#888888",
  textTertiary:  "#555555",

  // Brand accents
  profit:   "#22c55e",  // gains only
  loss:     "#e05252",  // losses only
  warning:  "#f59e0b",
  info:     "#3b82f6",
  purple:   "#8b5cf6",
  cyan:     "#06b6d4",

  // Border
  border:   "#1e1e1e",
  borderLight: "#2a2a2a",

  // Regime colors
  regime: {
    RISK_ON:   "#22c55e",
    RISK_OFF:  "#e05252",
    RANGE:     "#3b82f6",
    TREND:     "#06b6d4",
    EXPANSION: "#f59e0b",
    CHAOTIC:   "#f59e0b",
  },
} as const;

export const typography = {
  heading:   "SpaceGrotesk-Bold",
  headingMd: "SpaceGrotesk-Medium",
  body:      "System",
  mono:      "SpaceMono-Regular",
} as const;

export const spacing = {
  xs:   4,
  sm:   8,
  md:   12,
  lg:   16,
  xl:   20,
  xxl:  24,
  xxxl: 32,
} as const;

export const radius = {
  sm:  6,
  md:  10,
  lg:  14,
  xl:  18,
  xxl: 24,
  full: 9999,
} as const;

export const shadow = {
  card: {
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 4,
  },
  modal: {
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.5,
    shadowRadius: 12,
    elevation: 20,
  },
} as const;

// Score → color mapping
export function scoreColor(score: number): string {
  if (score >= 75) return colors.profit;
  if (score >= 55) return colors.warning;
  if (score >= 35) return colors.info;
  return colors.textTertiary;
}

export function scoreBadge(score: number): string {
  if (score >= 75) return "STRONG";
  if (score >= 55) return "GOOD";
  if (score >= 35) return "FAIR";
  return "WEAK";
}

export function regimeColor(regime: string | null): string {
  if (!regime) return colors.textTertiary;
  return colors.regime[regime as keyof typeof colors.regime] ?? colors.textSecondary;
}

export function changeColor(v: number | null | undefined): string {
  if (v == null) return colors.textTertiary;
  return v >= 0 ? colors.profit : colors.loss;
}
