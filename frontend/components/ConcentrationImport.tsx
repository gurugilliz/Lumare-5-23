"use client";

import { useState, useRef, useCallback } from "react";
import { T, css, tColor, tSector, type EntryData, type Category, genId } from "@/lib/concentration";
import { parseFidelityCSV, type FidelityPosition } from "@/lib/parseFidelityCSV";

interface ConcentrationImportProps {
  onImport: (data: {
    positions: Record<string, number>;
    entries: Record<string, EntryData>;
    newCategory: Category | null;
  }) => void;
  onClose: () => void;
  existingTickers: string[];
}

export function ConcentrationImport({ onImport, onClose, existingTickers }: ConcentrationImportProps) {
  const [parsed, setParsed] = useState<FidelityPosition[] | null>(null);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFile = useCallback((file: File) => {
    setError("");
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const text = e.target?.result as string;
        const positions = parseFidelityCSV(text);
        if (positions.length === 0) {
          setError("No positions found. Make sure this is a Fidelity positions CSV export.");
          return;
        }
        setParsed(positions);
      } catch {
        setError("Failed to parse CSV file.");
      }
    };
    reader.readAsText(file);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }, [handleFile]);

  const handleImport = useCallback(() => {
    if (!parsed) return;

    const totalValue = parsed.reduce((s, p) => s + p.currentValue, 0);
    const positions: Record<string, number> = {};
    const entries: Record<string, EntryData> = {};
    const newTickers: string[] = [];

    for (const p of parsed) {
      const weight = totalValue > 0 ? Math.round((p.currentValue / totalValue) * 100) : 0;
      if (weight <= 0) continue;
      positions[p.symbol] = weight;
      entries[p.symbol] = {
        shares: p.shares,
        entry: p.costBasisPerShare || p.lastPrice,
        stop: 0,
        target: 0,
        note: p.description,
      };
      if (!existingTickers.includes(p.symbol)) {
        newTickers.push(p.symbol);
      }
    }

    const newCategory: Category | null = newTickers.length > 0
      ? { id: genId(), label: "Imported", tickers: newTickers }
      : null;

    onImport({ positions, entries, newCategory });
  }, [parsed, existingTickers, onImport]);

  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 100,
      background: "rgba(0,0,0,0.7)", backdropFilter: "blur(4px)",
      display: "flex", alignItems: "center", justifyContent: "center",
    }} onClick={onClose}>
      <div style={{
        ...css.card, width: 600, maxHeight: "80vh", overflow: "auto",
        padding: "24px 28px",
      }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700, ...css.heading, margin: 0, color: T.textPrimary }}>
              Import Fidelity Positions
            </h2>
            <p style={{ fontSize: 11, color: T.textTert, margin: "4px 0 0" }}>
              Export positions from Fidelity as CSV, then drop it here.
            </p>
          </div>
          <button onClick={onClose} style={{
            background: "none", border: "none", color: T.textTert, fontSize: 20,
            cursor: "pointer", padding: "4px",
          }} onMouseEnter={e => e.currentTarget.style.color = T.loss}
            onMouseLeave={e => e.currentTarget.style.color = T.textTert}>{"\u00D7"}</button>
        </div>

        {!parsed ? (
          <>
            {/* Drop zone */}
            <div
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileRef.current?.click()}
              style={{
                border: `2px dashed ${dragging ? T.accent : T.border}`,
                borderRadius: 10, padding: "48px 24px", textAlign: "center",
                cursor: "pointer", transition: "border-color 0.15s",
                background: dragging ? T.accent + "08" : "transparent",
              }}
            >
              <div style={{ fontSize: 32, marginBottom: 12, color: T.textTert }}>{"\u2B07"}</div>
              <div style={{ fontSize: 13, color: T.textSecond, marginBottom: 4 }}>
                Drop your Fidelity CSV here
              </div>
              <div style={{ fontSize: 11, color: T.textTert }}>
                or click to browse
              </div>
            </div>
            <input ref={fileRef} type="file" accept=".csv" style={{ display: "none" }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); }} />

            <div style={{ fontSize: 10, color: T.textTert, marginTop: 12, lineHeight: 1.6 }}>
              Fidelity {"\u2192"} Accounts & Trade {"\u2192"} Positions {"\u2192"} Download (CSV)
            </div>
          </>
        ) : (
          <>
            {/* Preview table */}
            <div style={{ fontSize: 11, color: T.textSecond, marginBottom: 12 }}>
              Found {parsed.length} positions. Review and confirm import.
            </div>

            <div style={{ maxHeight: 320, overflow: "auto", marginBottom: 16 }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${T.border}` }}>
                    {["Symbol", "Shares", "Entry", "Value", "Weight"].map(h => (
                      <th key={h} style={{ ...css.label, padding: "6px 8px", textAlign: "left", fontSize: 9 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {parsed.map(p => {
                    const totalVal = parsed.reduce((s, x) => s + x.currentValue, 0);
                    const weight = totalVal > 0 ? ((p.currentValue / totalVal) * 100).toFixed(1) : "0";
                    const isNew = !existingTickers.includes(p.symbol);
                    return (
                      <tr key={p.symbol} style={{ borderBottom: `1px solid ${T.border}` }}>
                        <td style={{ padding: "8px", display: "flex", alignItems: "center", gap: 6 }}>
                          <div style={{ width: 5, height: 5, borderRadius: "50%", background: tColor(p.symbol) }} />
                          <span style={{ fontSize: 12, fontWeight: 700, ...css.mono, color: tColor(p.symbol) }}>
                            {p.symbol}
                          </span>
                          {isNew && (
                            <span style={{ fontSize: 8, fontWeight: 700, padding: "1px 4px", borderRadius: 3,
                              background: T.accent + "18", color: T.accent }}>NEW</span>
                          )}
                        </td>
                        <td style={{ padding: "8px", fontSize: 11, ...css.mono, color: T.textSecond }}>
                          {p.shares}
                        </td>
                        <td style={{ padding: "8px", fontSize: 11, ...css.mono, color: T.textSecond }}>
                          ${p.costBasisPerShare.toFixed(2)}
                        </td>
                        <td style={{ padding: "8px", fontSize: 11, ...css.mono, color: T.textSecond }}>
                          ${p.currentValue.toLocaleString()}
                        </td>
                        <td style={{ padding: "8px", fontSize: 11, ...css.mono, color: T.accent, fontWeight: 700 }}>
                          {weight}%
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={handleImport} style={{
                flex: 1, background: T.accent + "22", border: `1px solid ${T.accent}44`,
                borderRadius: 8, color: T.accent, fontSize: 13, fontWeight: 600,
                padding: "10px", cursor: "pointer", fontFamily: "inherit",
              }}>
                Import {parsed.length} positions
              </button>
              <button onClick={() => setParsed(null)} style={{
                background: "none", border: `1px solid ${T.border}`,
                borderRadius: 8, color: T.textTert, fontSize: 12,
                padding: "10px 16px", cursor: "pointer", fontFamily: "inherit",
              }}>
                Back
              </button>
            </div>
          </>
        )}

        {error && (
          <div style={{ fontSize: 11, color: T.loss, marginTop: 10 }}>{error}</div>
        )}
      </div>
    </div>
  );
}
