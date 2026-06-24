/**
 * GET /api/og/flow — branded 1200×630 share card for a single Flow signal.
 * Renders the exact values passed in the query string (sourced from a real
 * /flow recommendation at share-time) — no fabricated or invented numbers.
 *
 * Query params: symbol, type (CALL|PUT), strike, expiry (YYYY-MM-DD), score (0-100)
 */

import { ImageResponse } from "next/og";

export const runtime = "edge";

const SYMBOL_RE = /^[A-Z.]{1,10}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clampScore(raw: string | null): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n);
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);

  const symbolRaw = (searchParams.get("symbol") ?? "").toUpperCase();
  const symbol = SYMBOL_RE.test(symbolRaw) ? symbolRaw : null;
  const typeRaw = searchParams.get("type");
  const type = typeRaw === "CALL" || typeRaw === "PUT" ? typeRaw : null;
  const strikeNum = Number(searchParams.get("strike"));
  const strike = Number.isFinite(strikeNum) ? strikeNum : null;
  const expiryRaw = searchParams.get("expiry");
  const expiry = expiryRaw && DATE_RE.test(expiryRaw) ? expiryRaw : null;
  const score = clampScore(searchParams.get("score"));

  const hasSignal = symbol && type && strike != null && expiry && score != null;
  const isCall = type === "CALL";

  return new ImageResponse(
    (
      <div
        style={{
          width: "1200px",
          height: "630px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "#080808",
          padding: "64px",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          <div
            style={{
              width: "44px",
              height: "44px",
              borderRadius: "12px",
              background: "linear-gradient(135deg,#22c55e,#16a34a)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#fff",
              fontWeight: 700,
              fontSize: "22px",
            }}
          >
            L
          </div>
          <div style={{ color: "#fff", fontSize: "28px", fontWeight: 700, letterSpacing: "-0.5px" }}>
            Lumare Flow
          </div>
        </div>

        {hasSignal ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: "20px" }}>
              <div style={{ color: "#fff", fontSize: "96px", fontWeight: 800, letterSpacing: "-2px" }}>
                {symbol}
              </div>
              <div
                style={{
                  fontSize: "32px",
                  fontWeight: 700,
                  color: isCall ? "#22c55e" : "#e05252",
                  padding: "6px 20px",
                  borderRadius: "999px",
                  border: `2px solid ${isCall ? "#22c55e" : "#e05252"}`,
                }}
              >
                {type}
              </div>
            </div>
            <div style={{ display: "flex", gap: "48px", color: "#aaa", fontSize: "30px", fontFamily: "monospace" }}>
              <div style={{ display: "flex", flexDirection: "column" }}>
                <span style={{ fontSize: "16px", color: "#666", textTransform: "uppercase" }}>Strike</span>
                <span>${strike?.toFixed(2)}</span>
              </div>
              <div style={{ display: "flex", flexDirection: "column" }}>
                <span style={{ fontSize: "16px", color: "#666", textTransform: "uppercase" }}>Expiry</span>
                <span>{expiry}</span>
              </div>
              <div style={{ display: "flex", flexDirection: "column" }}>
                <span style={{ fontSize: "16px", color: "#666", textTransform: "uppercase" }}>Score</span>
                <span style={{ color: score! >= 70 ? "#22c55e" : score! >= 55 ? "#f59e0b" : "#888" }}>
                  {score}/100
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div style={{ color: "#fff", fontSize: "48px", fontWeight: 700 }}>
            Real-time options flow, free.
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div style={{ color: "#666", fontSize: "18px", fontFamily: "monospace" }}>
            EDUCATIONAL TOOL · NOT FINANCIAL ADVICE
          </div>
          <div style={{ color: "#22c55e", fontSize: "22px", fontFamily: "monospace", fontWeight: 700 }}>
            app.lumare.io/flow
          </div>
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}
