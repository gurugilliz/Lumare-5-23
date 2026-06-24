import type { Metadata } from "next";
import Link from "next/link";

const SITE_URL = "https://app.lumare.io";
const SYMBOL_RE = /^[A-Z.]{1,10}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface SearchParams {
  symbol?: string;
  type?: string;
  strike?: string;
  expiry?: string;
  score?: string;
}

function parseSignal(sp: SearchParams) {
  const symbolRaw = (sp.symbol ?? "").toUpperCase();
  const symbol = SYMBOL_RE.test(symbolRaw) ? symbolRaw : null;
  const type = sp.type === "CALL" || sp.type === "PUT" ? sp.type : null;
  const strikeNum = Number(sp.strike);
  const strike = Number.isFinite(strikeNum) ? strikeNum : null;
  const expiry = sp.expiry && DATE_RE.test(sp.expiry) ? sp.expiry : null;
  const scoreNum = Number(sp.score);
  const score = Number.isFinite(scoreNum) && scoreNum >= 0 && scoreNum <= 100 ? Math.round(scoreNum) : null;
  return symbol && type && strike != null && expiry && score != null
    ? { symbol, type, strike, expiry, score }
    : null;
}

function ogImageUrl(sp: SearchParams): string {
  const params = new URLSearchParams();
  if (sp.symbol) params.set("symbol", sp.symbol);
  if (sp.type) params.set("type", sp.type);
  if (sp.strike) params.set("strike", sp.strike);
  if (sp.expiry) params.set("expiry", sp.expiry);
  if (sp.score) params.set("score", sp.score);
  return `${SITE_URL}/api/og/flow?${params.toString()}`;
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}): Promise<Metadata> {
  const sp = await searchParams;
  const signal = parseSignal(sp);
  const title = signal
    ? `${signal.symbol} ${signal.type} ${signal.expiry} — Lumare Flow`
    : "Lumare Flow — Free Options Flow Intelligence";
  const description = signal
    ? `Score ${signal.score}/100 · Strike $${signal.strike.toFixed(2)} · Educational tool, not financial advice.`
    : "Free, real-time options flow and float intelligence. Educational tool, not financial advice.";
  const image = ogImageUrl(sp);

  return {
    title,
    description,
    openGraph: { title, description, images: [{ url: image, width: 1200, height: 630 }], url: `${SITE_URL}/flow/share` },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export default async function FlowSharePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const signal = parseSignal(sp);
  const isCall = signal?.type === "CALL";

  return (
    <div className="min-h-screen bg-black flex items-center justify-center p-6">
      <div className="max-w-lg w-full">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-green-500 to-green-700 flex items-center justify-center text-white font-bold">
            L
          </div>
          <span className="text-white text-xl font-bold tracking-tight">Lumare Flow</span>
        </div>

        {signal ? (
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-8 mb-6">
            <div className="flex items-baseline gap-4 mb-4">
              <span className="text-white text-5xl font-extrabold tracking-tight">{signal.symbol}</span>
              <span
                className={`text-sm font-bold px-3 py-1 rounded-full border ${
                  isCall ? "text-green-400 border-green-400/40" : "text-red-400 border-red-400/40"
                }`}
              >
                {signal.type}
              </span>
            </div>
            <div className="flex gap-8 font-mono text-gray-300 text-sm">
              <div>
                <p className="text-gray-500 text-[10px] uppercase mb-1">Strike</p>
                <p>${signal.strike.toFixed(2)}</p>
              </div>
              <div>
                <p className="text-gray-500 text-[10px] uppercase mb-1">Expiry</p>
                <p>{signal.expiry}</p>
              </div>
              <div>
                <p className="text-gray-500 text-[10px] uppercase mb-1">Score</p>
                <p className={signal.score >= 70 ? "text-green-400" : signal.score >= 55 ? "text-amber-400" : "text-gray-400"}>
                  {signal.score}/100
                </p>
              </div>
            </div>
            <p className="text-gray-500 text-[10px] font-mono mt-4">
              Snapshot of a live Flow signal, shared at the time the link was created.
              Options flow and scores change continuously — check{" "}
              <Link href="/flow" className="text-green-400 hover:underline">app.lumare.io/flow</Link> for the current state.
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-8 mb-6">
            <p className="text-white text-lg font-semibold mb-2">Free, real-time options flow intelligence</p>
            <p className="text-gray-400 text-sm">No signal data was attached to this link.</p>
          </div>
        )}

        <Link
          href="/flow"
          className="block w-full text-center py-3 rounded-xl bg-green-600 hover:bg-green-500 text-white font-semibold text-sm transition-colors"
        >
          View live Flow →
        </Link>

        <p className="text-gray-600 text-[9px] font-mono text-center mt-4">
          EDUCATIONAL TOOL — NOT FINANCIAL ADVICE. PAST PATTERNS DO NOT PREDICT FUTURE RETURNS.
        </p>
      </div>
    </div>
  );
}
