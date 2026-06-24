# Lumare — App Store Submission Guide

## App Store Tagline (170 chars max)

```
Institutional-grade capital intelligence. Live regime detection, signal analysis, options intelligence, and autonomous paper trading — in your pocket.
```
(148 chars ✓)

---

## App Store Description (4000 chars max)

```
LUMARE — Capital Intelligence Platform

Lumare puts institutional-grade market intelligence directly in your hands. The same analytical depth that hedge fund quants use, built for every investor.

YIELD COMPASS — REAL-TIME MACRO INTELLIGENCE
Lumare's proprietary Yield Compass engine tracks real yields as the primary market driver. When yields fall, nearly everything pumps. When they rise, everything dumps. Lumare makes this actionable — live Fed Funds rate, Treasury yield curve, CPI/NFP event playbook, and FOMC reaction guide all in one screen.

INTEL ENGINE — 5-SIGNAL ANALYSIS
Every asset gets a 0-100 conviction score computed from five independent engines:
• Trend: EMA stack, ADX, linear regression slope
• Momentum: RSI regime, MACD histogram, ROC
• Structure: ICT liquidity sweeps, break-of-structure, fair value gaps
• Flow: options imbalance, congressional/insider signals
• Macro: volatility percentile, liquidity conditions, regime state

REGIME DETECTION — 6 MARKET STATES
Lumare's regime engine classifies the market into RISK_ON, RISK_OFF, RANGE, TREND, EXPANSION, or CHAOTIC states in real time. Each state tells the bot and the analyst exactly what strategies are allowed — and blocks trading when conditions are dangerous.

OPTIONS INTELLIGENCE
Full Black-Scholes Greeks (Delta, Gamma, Theta, Vega) for any option contract, with a theta decay visualization showing exactly how time erodes your position value. Market-wide top picks, symbol-specific analysis with expiration strip, and a Best Play card that shows the highest-conviction trade across the entire chain.

CONGRESSIONAL ALPHA
Track real-time STOCK Act disclosures from members of Congress. See exactly which stocks politicians are buying and selling, often weeks before public news. Congressional insiders consistently outperform — Lumare surfaces that edge.

PAPER TRADING BOT
An autonomous 18-stream trading bot runs across 6 symbols × 3 timeframes (scalp/swing/position), generating paper trades 24/7. Watch it operate in real time. Once validated, you can connect a live Alpaca brokerage account to trade with real money.

AI ASSISTANT — CONTEXT-AWARE
Ask Lumare anything: "What's the regime right now?" "Should I add to NVDA?" "Run Intel on AAPL." The AI assistant knows what screen you're on, what asset you're analyzing, and gives you answers grounded in real market data — not hallucinations.

RISK WAR ROOM
Stress-test your portfolio against 2008, COVID, 2022, oil shocks, and rate spikes. See exactly how much your portfolio loses in each scenario. VaR calculation, correlation matrix, and portfolio heat monitoring.

---

DISCLAIMER: Lumare is an educational and analytical platform. Paper trading uses simulated money. Live trading requires a funded brokerage account and is the user's sole responsibility. Past signal performance does not guarantee future results. This is not financial advice.
```

---

## Screenshots — Required Sizes

| Device | Size |
|--------|------|
| iPhone 6.7" (iPhone 15 Pro Max) | 1290 × 2796 px |
| iPhone 6.1" (iPhone 15)         | 1179 × 2556 px |
| iPad 12.9"                      | 2048 × 2732 px |

**Required screens to screenshot:**
1. Home dashboard — net worth, regime, market pulse
2. Intel tab — score gauge, 7-tab analysis, trade levels
3. Options — expiration strip, Best Play card, Greeks
4. Macro — Yield Compass, FRED rates, event calendar
5. Markets — watchlist with live prices and sparklines

---

## EAS Build Commands

```bash
cd mobile

# Install dependencies
npm install

# Development build (runs on simulator or device via Expo Go)
npx eas build --profile development --platform ios
npx eas build --profile development --platform android

# Preview build (distributable .ipa / .apk for testing)
npx eas build --profile preview --platform all

# Production build (App Store / Play Store)
npx eas build --profile production --platform all

# Submit to App Store (requires Apple Developer account)
npx eas submit --platform ios

# Submit to Play Store (requires Google Play Console)
npx eas submit --platform android
```

## TestFlight Instructions

1. Complete a production iOS build: `npx eas build --profile production --platform ios`
2. Submit: `npx eas submit --platform ios`
3. In App Store Connect (appstoreconnect.apple.com):
   - Go to your app → TestFlight tab
   - Add internal testers (up to 100 people with Apple IDs)
   - Or create an external testing group for up to 10,000 testers
4. Testers install TestFlight from the App Store, then receive a link

## App Store Connect Metadata

- **Bundle ID**: io.lumare.app
- **Category**: Finance
- **Age Rating**: 17+ (infrequent/mild financial information)
- **Privacy Policy URL**: https://lumare-frontend.vercel.app/legal/privacy
- **Support URL**: mailto:blake.frontierlabs@gmail.com

## Apple Developer Program

- Cost: $99/year at developer.apple.com
- Required for TestFlight and App Store distribution
- Team ID needed in app.config.js → `appleTeamId`
- App Store Connect app ID needed in eas.json → `ascAppId`
