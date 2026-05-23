/**
 * Parse Fidelity CSV position exports.
 *
 * Fidelity CSVs have:
 * - Disclaimer/header lines before the actual table
 * - Column headers: Symbol, Description, Quantity, Last Price, Current Value, etc.
 * - Dollar signs, commas, parentheses in numeric fields
 * - Multiple account sections in one file
 * - Cash and total/summary rows to filter out
 */

export interface FidelityPosition {
  symbol: string;
  description: string;
  shares: number;
  lastPrice: number;
  costBasisPerShare: number;
  totalCostBasis: number;
  currentValue: number;
}

function cleanNumber(raw: string): number {
  if (!raw) return 0;
  // Remove $, commas, whitespace; handle parentheses as negative
  let s = raw.trim();
  const negative = s.startsWith("(") && s.endsWith(")");
  s = s.replace(/[$,()%\s]/g, "");
  if (s === "" || s === "--" || s === "n/a") return 0;
  const n = parseFloat(s);
  return isNaN(n) ? 0 : negative ? -n : n;
}

function isSkipRow(symbol: string): boolean {
  if (!symbol) return true;
  const skip = [
    "cash", "pending activity", "total", "account total",
    "core", "spaxx", "fcash", "fdrxx",
  ];
  return skip.some((s) => symbol.toLowerCase().includes(s));
}

export function parseFidelityCSV(csvText: string): FidelityPosition[] {
  const lines = csvText.split(/\r?\n/);

  // Find the header row containing "Symbol"
  let headerIdx = -1;
  let headers: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    if (cols.some((c) => c.toLowerCase() === "symbol")) {
      headerIdx = i;
      headers = cols.map((c) => c.toLowerCase());
      break;
    }
  }

  if (headerIdx === -1) return [];

  const col = (name: string) => headers.indexOf(name);
  const symbolIdx = col("symbol");
  const descIdx = headers.findIndex((h) => h.includes("description"));
  const qtyIdx = headers.findIndex((h) => h.includes("quantity"));
  const priceIdx = headers.findIndex((h) => h === "last price" || h === "current price" || h.includes("last price"));
  const valueIdx = headers.findIndex((h) => h === "current value" || h.includes("current value"));
  const costTotalIdx = headers.findIndex((h) => h.includes("cost basis total") || h === "cost basis");
  const costPerIdx = headers.findIndex((h) => h.includes("average cost") || h.includes("cost basis per"));

  if (symbolIdx === -1) return [];

  // Accumulate positions (may appear in multiple accounts)
  const posMap = new Map<string, FidelityPosition>();

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // Handle quoted CSV fields
    const cols: string[] = [];
    let current = "";
    let inQuotes = false;
    for (const char of line) {
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === "," && !inQuotes) {
        cols.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    cols.push(current.trim());

    const symbol = (cols[symbolIdx] || "").replace(/"/g, "").trim().toUpperCase();
    if (isSkipRow(symbol)) continue;
    // Skip rows that look like account headers
    if (symbol.length > 6 || /\d{4,}/.test(symbol)) continue;

    const shares = cleanNumber(cols[qtyIdx] || "");
    if (shares <= 0) continue;

    const lastPrice = cleanNumber(cols[priceIdx] || "");
    const currentValue = cleanNumber(cols[valueIdx] || "");
    const totalCostBasis = cleanNumber(cols[costTotalIdx] || "");
    const costBasisPerShare = costPerIdx >= 0
      ? cleanNumber(cols[costPerIdx] || "")
      : shares > 0 ? totalCostBasis / shares : 0;
    const description = (cols[descIdx] || "").replace(/"/g, "").trim();

    // Merge across accounts
    const existing = posMap.get(symbol);
    if (existing) {
      const totalShares = existing.shares + shares;
      existing.shares = totalShares;
      existing.currentValue += currentValue;
      existing.totalCostBasis += totalCostBasis;
      existing.costBasisPerShare = totalShares > 0 ? existing.totalCostBasis / totalShares : 0;
      existing.lastPrice = lastPrice || existing.lastPrice;
    } else {
      posMap.set(symbol, {
        symbol,
        description,
        shares,
        lastPrice,
        costBasisPerShare,
        totalCostBasis,
        currentValue,
      });
    }
  }

  return Array.from(posMap.values()).sort((a, b) => b.currentValue - a.currentValue);
}
