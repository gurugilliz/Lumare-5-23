"use client";

/**
 * Lumare — Portfolio Concentration Map
 * Institutional-grade position analysis with ETF look-through,
 * sector exposure, P&L tracking, correlation, and watchlist.
 *
 * Live prices via Polygon.io WebSocket stream.
 * Positions persist in localStorage.
 */

import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { usePriceStream } from "@/hooks/usePriceStream";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { usePriceAlerts } from "@/hooks/usePriceAlerts";
import { TradingChart } from "@/components/charts/TradingChart";
import { ConcentrationImport } from "@/components/ConcentrationImport";
import { AlertToast } from "@/components/AlertToast";
import {
  T, SEC, DB, css,
  tColor, tTheme, tSector, tBeta, genId,
  fmt$, fmtPct, fmtBeta,
  approxCorr, corrColor, calculateConcentration,
  FALLBACK_PRICES, ETF_W, MAG7,
  DEFAULT_CATS, DEFAULT_POS, DEFAULT_ENTRIES, DEFAULT_CAP, DEFAULT_WATCHLIST,
  type Category, type EntryData, type WatchlistItem,
} from "@/lib/concentration";

// ─── Shared primitives ────────────────────────────────────────────────────────

function MetricCard({ label, value, sub, accent, editable, onEdit, editingCap, capDraft, setCapDraft, onCapCommit }: {
  label: string; value: string; sub?: string; accent?: string; editable?: boolean;
  onEdit?: () => void; editingCap?: boolean; capDraft?: string;
  setCapDraft?: (v: string) => void; onCapCommit?: () => void;
}) {
  return (
    <div style={{ ...css.card, padding:"16px 20px", cursor:editable?"text":undefined }}
      onClick={editable && !editingCap ? onEdit : undefined}>
      <div style={{ ...css.label, marginBottom:8 }}>{label}</div>
      {editable && editingCap ? (
        <div style={{ display:"flex", alignItems:"center", gap:4 }}>
          <span style={{ fontSize:15, fontWeight:700, ...css.mono, color:T.accent }}>$</span>
          <input autoFocus value={capDraft}
            onChange={e=>setCapDraft?.(e.target.value.replace(/[^0-9]/g,""))}
            onBlur={onCapCommit}
            onKeyDown={e=>{ if(e.key==="Enter"||e.key==="Escape") onCapCommit?.(); }}
            style={{ background:"transparent", border:"none", outline:"none", color:T.accent,
              fontSize:20, fontWeight:700, ...css.mono, width:"100%", padding:0 }}/>
        </div>
      ) : (
        <>
          <div style={{ fontSize:22, fontWeight:700, ...css.mono,
            color:accent||T.textPrimary, letterSpacing:"-0.01em" }}>
            {value}
            {editable && <span style={{ fontSize:11, color:T.accent, marginLeft:6, fontWeight:400 }}>{"\u270E"}</span>}
          </div>
          {sub && <div style={{ fontSize:11, color:T.textTert, marginTop:4, ...css.mono }}>{sub}</div>}
        </>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const m = {
    ok:      { label:"Healthy",  color:T.profit },
    watch:   { label:"Watch",    color:"#f59e0b" },
    risk:    { label:"Elevated", color:T.loss },
  }[status] || { label:"\u2014", color:T.textTert };
  return (
    <span style={{ fontSize:10, fontWeight:700, padding:"3px 8px", borderRadius:20,
      background:m.color+"18", color:m.color, letterSpacing:"0.04em" }}>
      {m.label}
    </span>
  );
}

function SectorBadge({ ticker, small=false }: { ticker: string; small?: boolean }) {
  const s = tSector(ticker);
  const c = SEC[s] || SEC.Custom;
  return (
    <span style={{ fontSize:small?8:9, fontWeight:600, padding:small?"1px 4px":"2px 6px",
      borderRadius:4, background:c+"18", color:c,
      whiteSpace:"nowrap", letterSpacing:"0.03em", border:`1px solid ${c}22` }}>
      {s}
    </span>
  );
}

function AlertRow({ type, title, body }: { type: string; title: string; body: string }) {
  const s = {
    warning: { c:T.loss,    icon:"\u25B2" },
    info:    { c:T.accent,  icon:"\u25C6" },
    success: { c:T.profit,  icon:"\u25CF" },
  }[type] || { c:T.accent, icon:"\u25C6" };
  return (
    <div style={{ display:"flex", gap:10, padding:"10px 0",
      borderBottom:`1px solid ${T.border}` }}>
      <span style={{ fontSize:10, color:s.c, marginTop:1, flexShrink:0 }}>{s.icon}</span>
      <div>
        <div style={{ fontSize:12, fontWeight:600, color:T.textPrimary, marginBottom:2 }}>{title}</div>
        <div style={{ fontSize:11, color:T.textSecond, lineHeight:1.5 }}>{body}</div>
      </div>
    </div>
  );
}

function InlineEdit({ value, onChange, style={} }: { value: string; onChange: (v: string) => void; style?: React.CSSProperties }) {
  const [ed, setEd] = useState(false);
  const [d,  setD]  = useState(value);
  const commit = () => { const t=d.trim(); if(t) onChange(t); setEd(false); };
  return ed
    ? <input autoFocus value={d} onChange={e=>setD(e.target.value)} onBlur={commit}
        onKeyDown={e=>{ if(e.key==="Enter")commit(); if(e.key==="Escape")setEd(false); }}
        style={{ background:T.bgElevated, border:`1px solid ${T.accent}`, borderRadius:4,
          color:T.textPrimary, fontSize:13, fontWeight:600, padding:"2px 8px",
          outline:"none", fontFamily:"inherit", ...style }}/>
    : <span onClick={()=>{ setD(value); setEd(true); }} title="Click to rename"
        style={{ cursor:"text", borderBottom:`1px dashed ${T.borderHover}`,
          paddingBottom:1, ...style }}>{value}</span>;
}

function EditableNumber({ label, value, onChange, prefix="$", decimals=0 }: {
  label: string; value: number; onChange: (v: number) => void; prefix?: string; decimals?: number;
}) {
  const [ed, setEd] = useState(false);
  const [d,  setD]  = useState(String(value));
  const commit = () => { const n=parseFloat(d); if(!isNaN(n)&&n>=0) onChange(n); setEd(false); };
  const display = value ? `${prefix}${decimals>0?value.toFixed(decimals):Math.round(value).toLocaleString()}` : "\u2014";
  return (
    <div style={{ display:"flex", flexDirection:"column", gap:3 }}>
      <span style={{ fontSize:9, color:T.textTert, textTransform:"uppercase", letterSpacing:"0.08em" }}>{label}</span>
      {ed
        ? <input autoFocus value={d} onChange={e=>setD(e.target.value)} onBlur={commit}
            onKeyDown={e=>{ if(e.key==="Enter")commit(); if(e.key==="Escape")setEd(false); }}
            style={{ background:T.bgDeep, border:`1px solid ${T.accent}`, borderRadius:5,
              color:T.textPrimary, fontSize:12, ...css.mono, padding:"4px 8px", outline:"none", width:90 }}/>
        : <span onClick={()=>{ setD(String(value)); setEd(true); }}
            style={{ fontSize:12, ...css.mono, color:"#d4d4d4", cursor:"text",
              borderBottom:`1px dashed ${T.borderHover}`, paddingBottom:1, width:"fit-content" }}>
            {display}
          </span>
      }
    </div>
  );
}

// ─── Ticker search ────────────────────────────────────────────────────────────
function TickerSearch({ existing, onAdd, onCancel }: {
  existing: string[]; onAdd: (t: string) => void; onCancel?: () => void;
}) {
  const [val, setVal] = useState("");
  const [err, setErr] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  const suggestions = val.length >= 1
    ? Object.keys(DB).filter(t => (t.startsWith(val) || tTheme(t).toLowerCase().includes(val.toLowerCase())) && !existing.includes(t)).slice(0,7)
    : [];

  useEffect(() => { ref.current?.focus(); }, []);

  function submit(t?: string) {
    t = (t||val).trim().toUpperCase();
    if (!t) return;
    if (existing.includes(t)) { setErr(`${t} is already in your portfolio`); return; }
    if (t.length > 6) { setErr("Max 6 characters"); return; }
    onAdd(t); setVal(""); setErr("");
  }

  return (
    <div style={{ marginTop:8, position:"relative" }}>
      <div style={{ display:"flex", gap:6 }}>
        <input ref={ref} value={val}
          onChange={e=>{ setVal(e.target.value.toUpperCase()); setErr(""); }}
          onKeyDown={e=>{ if(e.key==="Enter")submit(); if(e.key==="Escape"){ if(val) setVal(""); else onCancel?.(); } }}
          placeholder="Search ticker or theme..."
          maxLength={6}
          style={{ flex:1, background:T.bgDeep, border:`1px solid ${T.borderHover}`,
            borderRadius:8, color:T.textPrimary, fontSize:12, ...css.mono,
            padding:"9px 12px", outline:"none", letterSpacing:"0.05em" }}
          onFocus={e=>e.target.style.borderColor=T.accent}
          onBlur={e=>e.target.style.borderColor=T.borderHover}/>
        <button onClick={()=>submit()}
          style={{ background:T.accent+"22", border:`1px solid ${T.accent}44`,
            borderRadius:8, color:T.accent, fontSize:12, fontWeight:600,
            padding:"9px 16px", cursor:"pointer", fontFamily:"inherit", whiteSpace:"nowrap" }}>
          Add
        </button>
        {onCancel && (
          <button onClick={onCancel}
            style={{ background:"none", border:`1px solid ${T.border}`, borderRadius:8,
              color:T.textTert, fontSize:12, padding:"9px 12px", cursor:"pointer", fontFamily:"inherit" }}>
            Cancel
          </button>
        )}
      </div>
      {suggestions.length > 0 && (
        <div style={{ position:"absolute", top:"calc(100% + 4px)", left:0, right:0,
          background:T.bgCard, border:`1px solid ${T.borderHover}`,
          borderRadius:8, zIndex:50, overflow:"hidden",
          boxShadow:"0 8px 24px rgba(0,0,0,0.4)" }}>
          {suggestions.map(t => (
            <div key={t} onClick={()=>submit(t)}
              style={{ display:"flex", alignItems:"center", gap:10, padding:"9px 14px",
                cursor:"pointer", borderBottom:`1px solid ${T.border}` }}
              onMouseEnter={e=>e.currentTarget.style.background=T.bgElevated}
              onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
              <div style={{ width:6, height:6, borderRadius:"50%", background:tColor(t), flexShrink:0 }}/>
              <span style={{ fontSize:12, fontWeight:700, ...css.mono, color:tColor(t), width:48 }}>{t}</span>
              <span style={{ fontSize:11, color:T.textSecond, flex:1 }}>{tTheme(t)}</span>
              <SectorBadge ticker={t} small/>
            </div>
          ))}
          <div style={{ padding:"7px 14px", fontSize:10, color:T.textTert }}>
            Not listed? Type any ticker and hit Add.
          </div>
        </div>
      )}
      {err && <div style={{ fontSize:11, color:T.loss, marginTop:6, paddingLeft:2 }}>{err}</div>}
    </div>
  );
}

// ─── Position row ─────────────────────────────────────────────────────────────
function PositionRow({ ticker, pct, entry, totalAlloc, prices,
  onChangePct, onChangeTicker, onChangeEntry, onRemove, allTickers, coreCapital, onSelectTicker }: {
  ticker: string; pct: number; entry: EntryData; totalAlloc: number;
  prices: Record<string, number>; onChangePct: (t: string, v: number) => void;
  onChangeTicker: (old: string, next: string) => void;
  onChangeEntry: (t: string, e: EntryData) => void;
  onRemove: (t: string) => void; allTickers: string[]; coreCapital: number;
  onSelectTicker?: (t: string) => void;
}) {
  const [editT,    setEditT]    = useState(false);
  const [draft,    setDraft]    = useState(ticker);
  const [expanded, setExpanded] = useState(false);
  const color = tColor(ticker);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function commitTicker() {
    const t = draft.trim().toUpperCase();
    if (t && t !== ticker && !allTickers.includes(t)) onChangeTicker(ticker, t);
    else setDraft(ticker);
    setEditT(false);
  }

  // Single click = chart, double click = edit
  function handleTickerClick() {
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
      setEditT(true); // double click
    } else {
      clickTimer.current = setTimeout(() => {
        clickTimer.current = null;
        onSelectTicker?.(ticker); // single click
      }, 250);
    }
  }

  const price     = prices[ticker] || entry.entry || 0;
  const pnlPct    = entry.entry > 0 ? ((price - entry.entry) / entry.entry) * 100 : null;
  const pnlDollar = entry.shares > 0 && entry.entry > 0 ? (price - entry.entry) * entry.shares : null;
  const rrRatio   = entry.entry > 0 && entry.stop > 0 && entry.target > 0
    ? ((entry.target - entry.entry) / (entry.entry - entry.stop)).toFixed(1)
    : null;
  const riskPct   = entry.entry > 0 && entry.stop > 0
    ? (((entry.entry - entry.stop) / entry.entry) * 100).toFixed(1)
    : null;
  const rewardPct = entry.entry > 0 && entry.target > 0
    ? (((entry.target - entry.entry) / entry.entry) * 100).toFixed(1)
    : null;

  const remaining = 100 - (totalAlloc - pct);
  const hasPnL    = pnlPct !== null;
  const isPos     = (pnlPct||0) >= 0;

  return (
    <div style={{ background:T.bgDeep, borderRadius:8, marginBottom:4,
      border:`1px solid ${expanded ? T.borderHover : T.border}`,
      overflow:"hidden", transition:"border-color 0.15s" }}>
      <div style={{ display:"grid", gridTemplateColumns:"180px 1fr 36px 28px",
        gap:8, alignItems:"center", padding:"10px 14px" }}>
        <div>
          <div style={{ display:"flex", alignItems:"center", gap:7, marginBottom:4 }}>
            <div style={{ width:6, height:6, borderRadius:"50%", background:color, flexShrink:0 }}/>
            {editT
              ? <input value={draft} autoFocus maxLength={6}
                  onChange={e=>setDraft(e.target.value.toUpperCase())}
                  onBlur={commitTicker}
                  onKeyDown={e=>{ if(e.key==="Enter")commitTicker(); if(e.key==="Escape"){setDraft(ticker);setEditT(false);} }}
                  style={{ width:60, background:T.bgElevated, border:`1px solid ${T.accent}`,
                    borderRadius:4, color, fontSize:13, fontWeight:700, padding:"1px 6px",
                    outline:"none", ...css.mono, textTransform:"uppercase" }}/>
              : <span onClick={handleTickerClick}
                  style={{ fontSize:13, fontWeight:700, ...css.mono, color,
                    cursor:"pointer", borderBottom:`1px dashed ${T.borderHover}` }}
                  title="Click for chart, double-click to edit">
                  {ticker}
                </span>
            }
          </div>
          <div style={{ paddingLeft:13 }}>
            <SectorBadge ticker={ticker} small/>
          </div>
        </div>
        <div>
          <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:4 }}>
            <input type="range" min={0} max={100} value={pct} step={1}
              onChange={e=>onChangePct(ticker, Math.min(+e.target.value, remaining))}
              style={{ flex:1, accentColor:color, cursor:"pointer", height:4 }}/>
            <span style={{ fontSize:12, fontWeight:700, ...css.mono, color,
              minWidth:36, textAlign:"right" }}>{pct}%</span>
          </div>
          <div style={{ display:"flex", justifyContent:"space-between",
            fontSize:10, color:T.textTert }}>
            <span>{fmt$(pct/100*coreCapital)}</span>
            {hasPnL
              ? <span style={{ color:isPos?T.profit:T.loss, fontWeight:600 }}>
                  {fmtPct(pnlPct)} {"\u00B7"} {isPos?"+":""}{fmt$(pnlDollar)}
                </span>
              : <span style={{ color:T.textTert, fontStyle:"italic" }}>No entry data</span>
            }
          </div>
        </div>
        <button onClick={()=>setExpanded(e=>!e)}
          style={{ background:expanded?T.bgElevated:"none",
            border:`1px solid ${expanded?T.borderHover:T.border}`,
            borderRadius:6, color:expanded?T.textPrimary:T.textTert,
            fontSize:10, padding:"4px", cursor:"pointer",
            display:"flex", alignItems:"center", justifyContent:"center",
            transition:"all 0.15s" }}>
          {expanded ? "\u25B2" : "\u25BC"}
        </button>
        <button onClick={()=>onRemove(ticker)}
          style={{ background:"none", border:"none", cursor:"pointer",
            color:T.textTert, fontSize:18, padding:0, lineHeight:1,
            display:"flex", alignItems:"center", justifyContent:"center" }}
          onMouseEnter={e=>e.currentTarget.style.color=T.loss}
          onMouseLeave={e=>e.currentTarget.style.color=T.textTert}>{"\u00D7"}</button>
      </div>
      {expanded && (
        <div style={{ padding:"12px 14px 14px", borderTop:`1px solid ${T.border}`,
          background:"var(--bg-primary)" }}>
          <div style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:16, marginBottom:12 }}>
            <EditableNumber label="Shares" value={entry.shares} prefix=""
              onChange={v=>onChangeEntry(ticker,{...entry,shares:v})}/>
            <EditableNumber label="Entry" value={entry.entry}
              onChange={v=>onChangeEntry(ticker,{...entry,entry:v})}/>
            <EditableNumber label="Stop loss" value={entry.stop}
              onChange={v=>onChangeEntry(ticker,{...entry,stop:v})}/>
            <EditableNumber label="Price target" value={entry.target}
              onChange={v=>onChangeEntry(ticker,{...entry,target:v})}/>
          </div>
          {rrRatio && (
            <div style={{ display:"flex", gap:20, marginBottom:10,
              padding:"8px 12px", background:T.bgElevated, borderRadius:6,
              fontSize:11, color:T.textSecond }}>
              <span>Risk <span style={{ color:T.loss, ...css.mono, fontWeight:600 }}>{"\u2212"}{riskPct}%</span></span>
              <span>Reward <span style={{ color:T.profit, ...css.mono, fontWeight:600 }}>+{rewardPct}%</span></span>
              <span>R:R <span style={{ color:"#f59e0b", ...css.mono, fontWeight:700 }}>{rrRatio}:1</span></span>
              {price > 0 && (
                <span style={{ marginLeft:"auto" }}>
                  Current <span style={{ color:T.textPrimary, ...css.mono }}>${price.toLocaleString()}</span>
                </span>
              )}
            </div>
          )}
          <div style={{ fontSize:9, color:T.textTert, textTransform:"uppercase",
            letterSpacing:"0.08em", marginBottom:5 }}>Thesis</div>
          <textarea value={entry.note||""}
            onChange={e=>onChangeEntry(ticker,{...entry,note:e.target.value})}
            placeholder="Entry thesis, catalyst, what would make you exit early..."
            rows={2}
            style={{ width:"100%", background:T.bgDeep, border:`1px solid ${T.border}`,
              borderRadius:6, color:"#d4d4d4", fontSize:11, fontFamily:"inherit",
              padding:"8px 12px", outline:"none", resize:"none",
              boxSizing:"border-box", lineHeight:1.6 }}
            onFocus={e=>e.target.style.borderColor=T.borderHover}
            onBlur={e=>e.target.style.borderColor=T.border}/>
        </div>
      )}
    </div>
  );
}

// ─── Category section ─────────────────────────────────────────────────────────
function CategorySection({ cat, positions, entries, totalAlloc, prices,
  onChangePct, onChangeTicker, onChangeEntry, onRemoveTicker, onAddTicker,
  onRename, onRemoveCat, allTickers, coreCapital, onSelectTicker }: {
  cat: Category; positions: Record<string, number>; entries: Record<string, EntryData>;
  totalAlloc: number; prices: Record<string, number>;
  onChangePct: (t: string, v: number) => void;
  onChangeTicker: (old: string, next: string) => void;
  onChangeEntry: (t: string, e: EntryData) => void;
  onRemoveTicker: (catId: string, t: string) => void;
  onAddTicker: (catId: string, t: string) => void;
  onRename: (id: string, n: string) => void;
  onRemoveCat: (id: string) => void;
  allTickers: string[]; coreCapital: number;
  onSelectTicker?: (t: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [adding,    setAdding]    = useState(false);
  const catPct = cat.tickers.reduce((s,t)=>s+(positions[t]||0),0);

  return (
    <div style={{ ...css.elevated, marginBottom:8, overflow:"hidden" }}>
      <div style={{ display:"flex", alignItems:"center", gap:10, padding:"11px 16px",
        borderBottom:collapsed?"none":`1px solid ${T.border}`, cursor:"pointer",
        background:T.bgElevated }}
        onClick={()=>setCollapsed(c=>!c)}>
        <span style={{ fontSize:11, color:T.textTert, userSelect:"none",
          transform:collapsed?"rotate(-90deg)":"none",
          display:"inline-block", transition:"transform 0.15s" }}>{"\u25BE"}</span>
        <InlineEdit value={cat.label} onChange={n=>onRename(cat.id,n)}
          style={{ fontSize:13, fontWeight:600, color:T.textPrimary, ...css.heading }}/>
        <div style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:12 }}>
          <span style={{ fontSize:11, ...css.mono, color:T.textTert }}>
            {catPct}% {"\u00B7"} {fmt$(catPct/100*coreCapital)}
          </span>
          <button onClick={e=>{ e.stopPropagation(); onRemoveCat(cat.id); }}
            style={{ background:"none", border:"none", cursor:"pointer",
              color:T.textTert, fontSize:16, padding:"0 2px", lineHeight:1 }}
            onMouseEnter={e=>e.currentTarget.style.color=T.loss}
            onMouseLeave={e=>e.currentTarget.style.color=T.textTert}>{"\u00D7"}</button>
        </div>
      </div>
      {!collapsed && (
        <div style={{ padding:"10px 14px 12px" }}>
          {cat.tickers.length===0 && (
            <div style={{ fontSize:12, color:T.textTert, padding:"16px 0",
              textAlign:"center", fontStyle:"italic" }}>
              No positions {"\u2014"} search and add a ticker below
            </div>
          )}
          {cat.tickers.map(ticker=>(
            <PositionRow key={ticker} ticker={ticker}
              pct={positions[ticker]||0}
              entry={entries[ticker]||{shares:0,entry:0,stop:0,target:0,note:""}}
              totalAlloc={totalAlloc}
              prices={prices}
              onChangePct={onChangePct}
              onChangeTicker={onChangeTicker}
              onChangeEntry={onChangeEntry}
              onRemove={t=>onRemoveTicker(cat.id,t)}
              allTickers={allTickers}
              coreCapital={coreCapital}
              onSelectTicker={onSelectTicker}/>
          ))}
          {adding
            ? <TickerSearch existing={allTickers}
                onAdd={t=>{ onAddTicker(cat.id,t); setAdding(false); }}
                onCancel={()=>setAdding(false)}/>
            : <button onClick={()=>setAdding(true)}
                style={{ marginTop:8, background:"none",
                  border:`1px dashed ${T.border}`, borderRadius:6,
                  color:T.textTert, fontSize:11, padding:"7px 12px",
                  cursor:"pointer", width:"100%", fontFamily:"inherit",
                  transition:"all 0.15s" }}
                onMouseEnter={e=>{ e.currentTarget.style.borderColor=T.accent; e.currentTarget.style.color=T.accent; }}
                onMouseLeave={e=>{ e.currentTarget.style.borderColor=T.border; e.currentTarget.style.color=T.textTert; }}>
                + Add position to {cat.label}
              </button>
          }
        </div>
      )}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function ConcentrationPage() {
  // Live prices from Polygon via WebSocket
  const { priceMap, connected } = usePriceStream();
  const prices: Record<string, number> = useMemo(() => {
    const result: Record<string, number> = { ...FALLBACK_PRICES };
    priceMap.forEach((data, symbol) => { result[symbol] = data.price; });
    return result;
  }, [priceMap]);

  // Persisted state
  const [positions,   setPositions]   = useLocalStorage<Record<string, number>>("lumare:concentration:positions", DEFAULT_POS);
  const [categories,  setCategories]  = useLocalStorage<Category[]>("lumare:concentration:categories", DEFAULT_CATS);
  const [entries,     setEntries]     = useLocalStorage<Record<string, EntryData>>("lumare:concentration:entries", DEFAULT_ENTRIES);
  const [coreCapital, setCoreCapital] = useLocalStorage<number>("lumare:concentration:capital", DEFAULT_CAP);
  const [watchlist,   setWatchlist]   = useLocalStorage<WatchlistItem[]>("lumare:concentration:watchlist", DEFAULT_WATCHLIST);
  const [driftPct,    setDriftPct]    = useLocalStorage<number>("lumare:concentration:driftPct", 15);

  // Transient UI state
  const [editingCap,  setEditingCap]  = useState(false);
  const [capDraft,    setCapDraft]    = useState("");
  const [activeTab,   setActiveTab]   = useState("positions");
  const [addingWatch, setAddingWatch] = useState(false);
  const [wInput,  setWInput]  = useState("");
  const [wNote,   setWNote]   = useState("");
  const [wAlert,  setWAlert]  = useState("");
  const [showImport, setShowImport]   = useState(false);
  const [chartTicker, setChartTicker] = useState<string | null>(null);
  const [chartWidth, setChartWidth] = useState(40);
  const resizing = useRef(false);
  const watchRef = useRef<HTMLInputElement>(null);

  const allTickers = useMemo(()=>[...new Set(categories.flatMap(c=>c.tickers))],[categories]);

  // Price alerts
  const { activeAlerts, dismissAlert } = usePriceAlerts(watchlist, priceMap);

  // ── Handlers ─────────────────────────────────────────────────────────────────
  const handleChangePct = useCallback((ticker: string, val: number) => {
    setPositions(prev => {
      const others = Object.entries(prev).filter(([t])=>t!==ticker).reduce((s,[,v])=>s+v,0);
      return { ...prev, [ticker]: Math.max(0, Math.min(val, 100-others)) };
    });
  }, [setPositions]);

  const handleChangeTicker = useCallback((oldT: string, newT: string) => {
    setPositions(prev  => { const n={...prev,[newT]:prev[oldT]??0}; delete n[oldT]; return n; });
    setEntries(prev    => { const n={...prev,[newT]:prev[oldT]??{shares:0,entry:0,stop:0,target:0,note:""}}; delete n[oldT]; return n; });
    setCategories(prev => prev.map(c=>({...c,tickers:c.tickers.map(t=>t===oldT?newT:t)})));
  }, [setPositions, setEntries, setCategories]);

  const handleAddTicker = useCallback((catId: string, ticker: string) => {
    setPositions(prev => { const total=Object.values(prev).reduce((s,v)=>s+v,0); return {...prev,[ticker]:prev[ticker]??Math.min(5,Math.max(0,100-total))}; });
    setEntries(prev   => ({ ...prev, [ticker]: prev[ticker]??{shares:0,entry:0,stop:0,target:0,note:""} }));
    setCategories(prev => prev.map(c=>c.id===catId?{...c,tickers:[...c.tickers,ticker]}:c));
  }, [setPositions, setEntries, setCategories]);

  const handleRemoveTicker = useCallback((catId: string, ticker: string) => {
    setCategories(prev => prev.map(c=>c.id===catId?{...c,tickers:c.tickers.filter(t=>t!==ticker)}:c));
  }, [setCategories]);

  const handleChangeEntry = useCallback((ticker: string, e: EntryData) => setEntries(prev=>({...prev,[ticker]:e})), [setEntries]);
  const handleRename    = useCallback((id: string,n: string)=> setCategories(prev=>prev.map(c=>c.id===id?{...c,label:n}:c)),[setCategories]);
  const handleRemoveCat = useCallback((id: string)   => setCategories(prev=>prev.filter(c=>c.id!==id)),[setCategories]);
  const handleAddCat    = useCallback(()   => setCategories(prev=>[...prev,{id:genId(),label:"New Group",tickers:[]}]),[setCategories]);

  const commitCap = () => {
    const v=parseInt(capDraft,10);
    if (!isNaN(v)&&v>0) setCoreCapital(v);
    setEditingCap(false);
  };

  // CSV import handler
  const handleImport = useCallback((data: {
    positions: Record<string, number>;
    entries: Record<string, EntryData>;
    newCategory: Category | null;
  }) => {
    setPositions(prev => ({ ...prev, ...data.positions }));
    setEntries(prev => ({ ...prev, ...data.entries }));
    if (data.newCategory) {
      setCategories(prev => [...prev, data.newCategory!]);
    }
    setShowImport(false);
  }, [setPositions, setEntries, setCategories]);

  // ── Core calculations ─────────────────────────────────────────────────────────
  const calc = useMemo(
    () => calculateConcentration(positions, entries, prices, allTickers, coreCapital, driftPct),
    [positions, entries, prices, allTickers, coreCapital, driftPct]
  );

  const { mag7, totalMag7, totalAlloc, deployed, pnlRows, totalPnL, sectors, portBeta, corrMatrix, matT, alerts } = calc;

  const tabs = [
    { id:"positions",   label:"Positions" },
    { id:"pnl",         label:"P&L" },
    { id:"mag7",        label:"Mag 7" },
    { id:"sectors",     label:"Sectors" },
    { id:"correlation", label:"Correlation" },
  ];

  // Detect demo defaults — true if positions still match the bundled sample
  const isDemoDefaults = useMemo(() => {
    const keys = Object.keys(positions);
    const defaultKeys = Object.keys(DEFAULT_POS);
    if (keys.length !== defaultKeys.length) return false;
    return keys.every((k) => positions[k] === DEFAULT_POS[k]);
  }, [positions]);

  const resetToEmpty = useCallback(() => {
    if (!confirm("Clear demo portfolio and start fresh? This cannot be undone.")) return;
    setPositions({});
    setEntries({});
  }, [setPositions, setEntries]);

  // ── Render ────────────────────────────────────────────────────────────────────
  return (
    <div style={{ fontFamily:"var(--font-body, 'Inter','DM Sans',sans-serif)", background:T.bgPrimary,
      minHeight:"100vh", color:T.textPrimary, padding:"32px 28px" }}>

      {/* ── DEMO BANNER (only if user hasn't customized) ──────────────────── */}
      {isDemoDefaults && (
        <div style={{
          background:"rgba(245, 158, 11, 0.08)",
          border:"1px solid rgba(245, 158, 11, 0.25)",
          borderRadius:8,
          padding:"10px 14px",
          marginBottom:18,
          display:"flex",
          alignItems:"center",
          justifyContent:"space-between",
          gap:12,
        }}>
          <div style={{ display:"flex", alignItems:"center", gap:10 }}>
            <span style={{
              fontSize:9, fontWeight:700, padding:"2px 7px", borderRadius:4,
              background:"rgba(245, 158, 11, 0.18)", color:"#fbbf24", letterSpacing:"0.1em",
            }}>DEMO</span>
            <span style={{ fontSize:12, color:T.textSecond }}>
              You're viewing a sample portfolio. Customize positions below or
              <span style={{ color:T.textTert }}> import your real holdings.</span>
            </span>
          </div>
          <div style={{ display:"flex", gap:8 }}>
            <button onClick={() => setShowImport(true)}
              style={{ background:"transparent", border:"1px solid rgba(245, 158, 11, 0.4)",
                borderRadius:6, padding:"5px 10px", cursor:"pointer",
                fontSize:11, color:"#fbbf24", fontFamily:"inherit" }}>
              Import CSV
            </button>
            <button onClick={resetToEmpty}
              style={{ background:"transparent", border:"1px solid rgba(245, 158, 11, 0.25)",
                borderRadius:6, padding:"5px 10px", cursor:"pointer",
                fontSize:11, color:T.textSecond, fontFamily:"inherit" }}>
              Start Empty
            </button>
          </div>
        </div>
      )}

      {/* ── HEADER ─────────────────────────────────────────────────────────── */}
      <div style={{ display:"flex", alignItems:"flex-start",
        justifyContent:"space-between", marginBottom:28 }}>
        <div>
          <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:6 }}>
            <span style={{ fontSize:10, fontWeight:700, letterSpacing:"0.15em",
              textTransform:"uppercase", color:T.accent }}>Lumare</span>
            <span style={{ fontSize:10, color:T.textTert }}>/</span>
            <span style={{ fontSize:10, color:T.textTert }}>Portfolio</span>
            <span style={{ fontSize:10, color:T.textTert }}>/</span>
            <span style={{ fontSize:10, color:T.textSecond }}>Concentration</span>
            {connected && (
              <span style={{ fontSize:9, fontWeight:700, padding:"2px 6px", borderRadius:4,
                background:T.profit+"18", color:T.profit, marginLeft:8 }}>LIVE</span>
            )}
            {!connected && (
              <span style={{ fontSize:9, fontWeight:700, padding:"2px 6px", borderRadius:4,
                background:T.loss+"18", color:T.loss, marginLeft:8 }}>OFFLINE</span>
            )}
          </div>
          <h1 style={{ fontSize:26, fontWeight:700, margin:0,
            letterSpacing:"-0.02em", ...css.heading, color:T.textPrimary }}>
            Concentration Map
          </h1>
          <p style={{ fontSize:12, color:T.textTert, margin:"5px 0 0", lineHeight:1.5 }}>
            ETF look-through {"\u00B7"} Sector exposure {"\u00B7"} Live P&L {"\u00B7"} Correlation
          </p>
        </div>
        <div style={{ display:"flex", alignItems:"center", gap:8 }}>
          {/* Import CSV */}
          <button onClick={()=>setShowImport(true)}
            style={{ background:T.bgCard, border:`1px solid ${T.border}`,
              borderRadius:8, padding:"8px 14px", cursor:"pointer",
              fontSize:11, color:T.textSecond, fontFamily:"inherit",
              transition:"all 0.15s" }}
            onMouseEnter={e=>{ e.currentTarget.style.borderColor=T.accent; e.currentTarget.style.color=T.accent; }}
            onMouseLeave={e=>{ e.currentTarget.style.borderColor=T.border; e.currentTarget.style.color=T.textSecond; }}>
            Import CSV
          </button>
          {/* Rebalance threshold */}
          <div style={{ display:"flex", alignItems:"center", gap:8,
            background:T.bgCard, border:`1px solid ${T.border}`,
            borderRadius:8, padding:"8px 14px" }}>
            <span style={{ fontSize:11, color:T.textTert }}>Rebalance trigger</span>
            <input type="number" min={1} max={50} value={driftPct}
              onChange={e=>setDriftPct(+e.target.value)}
              style={{ width:42, background:T.bgElevated, border:`1px solid ${T.border}`,
                borderRadius:5, color:T.textPrimary, fontSize:12, ...css.mono,
                padding:"3px 6px", outline:"none", textAlign:"center" }}/>
            <span style={{ fontSize:11, color:T.textTert }}>% drift</span>
          </div>
        </div>
      </div>

      {/* ── METRIC STRIP ───────────────────────────────────────────────────── */}
      <div style={{ display:"grid", gridTemplateColumns:"repeat(5,1fr)", gap:10, marginBottom:24 }}>
        <MetricCard
          label="Core Capital" editable
          value={`$${coreCapital.toLocaleString()}`}
          editingCap={editingCap} capDraft={capDraft}
          setCapDraft={setCapDraft} onCapCommit={commitCap}
          onEdit={()=>{ setCapDraft(coreCapital.toString()); setEditingCap(true); }}/>
        <MetricCard
          label="Capital Deployed"
          value={`${deployed}%`}
          sub={`${fmt$(deployed/100*coreCapital)} of ${fmt$(coreCapital)}`}
          accent={totalAlloc>100?T.loss:deployed>=95?T.profit:undefined}/>
        <MetricCard
          label="Mag 7 Look-through"
          value={`${totalMag7.toFixed(1)}%`}
          sub={fmt$(totalMag7/100*coreCapital)}
          accent={totalMag7>60?T.loss:totalMag7>50?"#f59e0b":T.profit}/>
        <MetricCard
          label="Portfolio Beta"
          value={fmtBeta(portBeta)}
          sub="vs. market \u03B2 1.00"
          accent={portBeta>2?T.loss:portBeta>1.5?"#f59e0b":undefined}/>
        <MetricCard
          label="Unrealised P&L"
          value={`${totalPnL>=0?"+":""}${fmt$(totalPnL)}`}
          sub={`${pnlRows.length} positions tracked`}
          accent={totalPnL>=0?T.profit:T.loss}/>
      </div>

      {/* Capital deployed bar */}
      <div style={{ marginBottom:24 }}>
        <div style={{ height:3, background:T.bgElevated, borderRadius:2, overflow:"hidden" }}>
          <div style={{ height:"100%", borderRadius:2, transition:"width 0.4s ease",
            width:`${Math.min(100,totalAlloc)}%`,
            background:totalAlloc>100?T.loss:deployed>=95?T.profit:"#f59e0b" }}/>
        </div>
        <div style={{ display:"flex", justifyContent:"space-between",
          marginTop:5, fontSize:10, color:T.textTert }}>
          <span>Available: {fmt$(Math.max(0,100-totalAlloc)/100*coreCapital)}</span>
          {totalAlloc>100 && <span style={{color:T.loss}}>{"\u26A0"} {totalAlloc-100}% over limit</span>}
          {totalAlloc<=100 && totalAlloc>=95 && <span style={{color:T.profit}}>Fully deployed</span>}
          {totalAlloc<95  && <span>{100-totalAlloc}% undeployed</span>}
        </div>
      </div>

      {/* ── TABS ────────────────────────────────────────────────────────────── */}
      <div style={{ display:"flex", gap:2, marginBottom:20, background:T.bgCard,
        padding:3, borderRadius:8, width:"fit-content",
        border:`1px solid ${T.border}` }}>
        {tabs.map(t=>(
          <button key={t.id} onClick={()=>setActiveTab(t.id)} style={{
            padding:"7px 18px", borderRadius:6, border:"none",
            cursor:"pointer", fontSize:12, fontWeight:500, fontFamily:"inherit",
            background:activeTab===t.id?T.bgElevated:"transparent",
            color:activeTab===t.id?T.textPrimary:T.textTert,
            transition:"all 0.12s" }}>
            {t.label}
          </button>
        ))}
      </div>

      {/* ── MAIN LAYOUT (with optional chart panel) ────────────────────────── */}
      <div style={{ display:"flex", gap:16 }}>

        {/* Left: concentration content */}
        <div style={{ flex:1, minWidth:0 }}>
          <div style={{ display:"grid", gridTemplateColumns: chartTicker ? "1fr 272px" : "1fr 272px 244px",
            gap:16, alignItems:"start" }}>

            {/* MAIN PANEL */}
            <div>
              {/* POSITIONS */}
              {activeTab==="positions" && (
                <>
                  {categories.map(cat=>(
                    <CategorySection key={cat.id} cat={cat}
                      positions={positions} entries={entries}
                      totalAlloc={totalAlloc} prices={prices}
                      onChangePct={handleChangePct}
                      onChangeTicker={handleChangeTicker}
                      onChangeEntry={handleChangeEntry}
                      onRemoveTicker={handleRemoveTicker}
                      onAddTicker={handleAddTicker}
                      onRename={handleRename}
                      onRemoveCat={handleRemoveCat}
                      allTickers={allTickers} coreCapital={coreCapital}
                      onSelectTicker={setChartTicker}/>
                  ))}
                  <button onClick={handleAddCat}
                    style={{ width:"100%", padding:"10px", background:"none",
                      border:`1px dashed ${T.border}`, borderRadius:10,
                      color:T.textTert, fontSize:12, cursor:"pointer",
                      fontFamily:"inherit", marginTop:4, transition:"all 0.15s" }}
                    onMouseEnter={e=>{ e.currentTarget.style.borderColor=T.profit; e.currentTarget.style.color=T.profit; }}
                    onMouseLeave={e=>{ e.currentTarget.style.borderColor=T.border; e.currentTarget.style.color=T.textTert; }}>
                    + Add group
                  </button>
                </>
              )}

              {/* P&L */}
              {activeTab==="pnl" && (
                <div style={{ ...css.card, padding:"20px 20px 8px" }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:16 }}>
                    <div style={{ ...css.label }}>Unrealised P&L by position</div>
                    <div style={{ fontSize:14, fontWeight:700, ...css.mono, color:totalPnL>=0?T.profit:T.loss }}>
                      {totalPnL>=0?"+":""}{fmt$(totalPnL,false)}
                    </div>
                  </div>
                  {pnlRows.length===0 && (
                    <div style={{ fontSize:12, color:T.textTert, textAlign:"center", padding:"32px 0", fontStyle:"italic" }}>
                      Expand any position in the Positions tab to enter shares and entry price
                    </div>
                  )}
                  {pnlRows.map(row=>{
                    const isPos=row.pnlDollar>=0;
                    const rrRatio = row.entry>0&&row.stop>0&&row.target>0
                      ? ((row.target-row.entry)/(row.entry-row.stop)).toFixed(1) : null;
                    return (
                      <div key={row.ticker} style={{ padding:"12px 0", borderBottom:`1px solid ${T.border}`, cursor:"pointer" }}
                        onClick={()=>setChartTicker(row.ticker)}>
                        <div style={{ display:"grid", gridTemplateColumns:"140px 1fr 96px 110px", gap:12, alignItems:"center" }}>
                          <div>
                            <div style={{ display:"flex", alignItems:"center", gap:6, marginBottom:4 }}>
                              <div style={{ width:6, height:6, borderRadius:"50%", background:tColor(row.ticker), flexShrink:0 }}/>
                              <span style={{ fontSize:13, fontWeight:700, ...css.mono, color:tColor(row.ticker) }}>{row.ticker}</span>
                            </div>
                            <div style={{ paddingLeft:12 }}><SectorBadge ticker={row.ticker} small/></div>
                          </div>
                          <div>
                            <div style={{ display:"flex", gap:10, fontSize:10, color:T.textTert, marginBottom:6 }}>
                              <span>{row.shares} sh @ ${row.entry}</span>
                              <span>Now <span style={{ ...css.mono, color:T.textSecond }}>${row.price}</span></span>
                              {rrRatio && <span>R:R <span style={{ color:"#f59e0b", ...css.mono }}>{rrRatio}:1</span></span>}
                            </div>
                            <div style={{ height:4, background:T.bgElevated, borderRadius:2, overflow:"hidden" }}>
                              <div style={{ height:"100%", borderRadius:2, width:`${Math.min(100,Math.abs(row.pnlPct)*2)}%`,
                                background:isPos?T.profit:T.loss, transition:"width 0.3s" }}/>
                            </div>
                            {row.stop>0&&row.target>0 && (
                              <div style={{ display:"flex", justifyContent:"space-between", fontSize:9, marginTop:3, color:T.textTert }}>
                                <span style={{color:T.loss+"88"}}>Stop ${row.stop}</span>
                                <span>Entry ${row.entry}</span>
                                <span style={{color:T.profit+"88"}}>Target ${row.target}</span>
                              </div>
                            )}
                          </div>
                          <div style={{ textAlign:"right" }}>
                            <div style={{ fontSize:15, fontWeight:700, ...css.mono, color:isPos?T.profit:T.loss }}>{fmtPct(row.pnlPct)}</div>
                            <div style={{ fontSize:10, color:T.textTert, marginTop:2 }}>{row.pct}% of core</div>
                          </div>
                          <div style={{ textAlign:"right" }}>
                            <div style={{ fontSize:13, fontWeight:700, ...css.mono, color:isPos?T.profit:T.loss }}>
                              {isPos?"+":""}{fmt$(row.pnlDollar)}
                            </div>
                            <div style={{ fontSize:10, color:T.textTert, marginTop:2 }}>Mkt {fmt$(row.mktVal)}</div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* MAG 7 */}
              {activeTab==="mag7" && (
                <div style={{ ...css.card, padding:"20px 20px 8px" }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:16 }}>
                    <div style={{ ...css.label }}>Mag 7 ETF look-through</div>
                    <span style={{ fontSize:10, color:T.textTert }}>
                      Direct + VOO {positions.VOO||0}% + QQQ {positions.QQQ||0}%
                    </span>
                  </div>
                  <div style={{ display:"grid", gridTemplateColumns:"150px 60px 60px 60px 80px 90px 80px",
                    gap:8, paddingBottom:10, borderBottom:`1px solid ${T.border}`, marginBottom:2 }}>
                    {["Name","Direct","VOO","QQQ","Total","Amount","Risk"].map(h=>(
                      <div key={h} style={{ ...css.label, marginBottom:0, fontSize:9 }}>{h}</div>
                    ))}
                  </div>
                  {mag7.map(row=>{
                    const color=tColor(row.ticker);
                    const risk=row.total>20?"risk":row.total>12?"watch":"ok";
                    return (
                      <div key={row.ticker} style={{ display:"grid", gridTemplateColumns:"150px 60px 60px 60px 80px 90px 80px",
                        gap:8, alignItems:"center", padding:"11px 0", borderBottom:`1px solid ${T.border}`, cursor:"pointer" }}
                        onClick={()=>setChartTicker(row.ticker)}>
                        <div>
                          <div style={{ display:"flex", alignItems:"center", gap:7, marginBottom:4 }}>
                            <div style={{ width:6,height:6,borderRadius:"50%",background:color,flexShrink:0}}/>
                            <span style={{ fontSize:12,fontWeight:700,...css.mono,color }}>{row.ticker}</span>
                          </div>
                          <div style={{ display:"flex", gap:8, alignItems:"center", paddingLeft:13 }}>
                            <div style={{ flex:1, maxWidth:80, height:3, background:T.bgElevated, borderRadius:2, overflow:"hidden" }}>
                              <div style={{ height:"100%", width:`${Math.min(100,(row.total/25)*100)}%`, background:color, borderRadius:2 }}/>
                            </div>
                          </div>
                        </div>
                        <span style={{ fontSize:11,...css.mono, color:row.direct>0?T.textSecond:T.textTert }}>{row.direct.toFixed(1)}%</span>
                        <span style={{ fontSize:11,...css.mono,color:T.textTert }}>{row.viaVOO.toFixed(1)}%</span>
                        <span style={{ fontSize:11,...css.mono,color:T.textTert }}>{row.viaQQQ.toFixed(1)}%</span>
                        <span style={{ fontSize:13,fontWeight:700,...css.mono, color:row.total>18?T.loss:row.total>12?"#f59e0b":T.textPrimary }}>{row.total.toFixed(1)}%</span>
                        <span style={{ fontSize:11,...css.mono,color:T.textSecond }}>{fmt$(row.dollars)}</span>
                        <StatusBadge status={risk}/>
                      </div>
                    );
                  })}
                  <div style={{ display:"grid", gridTemplateColumns:"150px 60px 60px 60px 80px 90px 80px",
                    gap:8, alignItems:"center", padding:"12px 0 4px", borderTop:`1px solid ${T.borderHover}` }}>
                    <span style={{ fontSize:10,fontWeight:700,color:T.textTert, textTransform:"uppercase",letterSpacing:"0.08em" }}>Total</span>
                    <span/><span/><span/>
                    <span style={{ fontSize:14,fontWeight:700,...css.mono, color:totalMag7>60?T.loss:totalMag7>50?"#f59e0b":T.profit }}>{totalMag7.toFixed(1)}%</span>
                    <span style={{ fontSize:11,...css.mono,color:T.textSecond }}>{fmt$(totalMag7/100*coreCapital)}</span>
                    <StatusBadge status={totalMag7>60?"risk":totalMag7>50?"watch":"ok"}/>
                  </div>
                </div>
              )}

              {/* SECTORS */}
              {activeTab==="sectors" && (
                <div>
                  <div style={{ ...css.card, padding:"20px", marginBottom:12 }}>
                    <div style={{ ...css.label, marginBottom:14 }}>Allocation by sector</div>
                    <div style={{ display:"flex", height:16, borderRadius:4, overflow:"hidden", marginBottom:14, gap:"1px" }}>
                      {sectors.map(s=>{
                        const c=SEC[s.sector]||SEC.Custom;
                        return <div key={s.sector} title={`${s.sector}: ${s.pct.toFixed(1)}%`}
                          style={{ width:`${(s.pct/Math.max(totalAlloc,1))*100}%`, background:c, minWidth:s.pct>2?2:0 }}/>;
                      })}
                    </div>
                    <div style={{ display:"flex", flexWrap:"wrap", gap:"8px 16px" }}>
                      {sectors.map(s=>{
                        const c=SEC[s.sector]||SEC.Custom;
                        return (
                          <div key={s.sector} style={{ display:"flex",alignItems:"center",gap:6 }}>
                            <div style={{ width:8,height:8,borderRadius:2,background:c }}/>
                            <span style={{ fontSize:11,color:T.textSecond }}>{s.sector}</span>
                            <span style={{ fontSize:11,...css.mono,color:c,fontWeight:700 }}>{s.pct.toFixed(1)}%</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  {sectors.map(s=>{
                    const c=SEC[s.sector]||SEC.Custom;
                    const heavy=s.pct>40;
                    return (
                      <div key={s.sector} style={{ ...css.card, marginBottom:8, borderLeft:`3px solid ${c}`, padding:"14px 18px" }}>
                        <div style={{ display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10 }}>
                          <div style={{ display:"flex",alignItems:"center",gap:8 }}>
                            <span style={{ fontSize:13,fontWeight:700,color:c,...css.heading }}>{s.sector}</span>
                            {heavy && <span style={{ fontSize:9,fontWeight:700,padding:"2px 6px",borderRadius:4,background:T.loss+"18",color:T.loss }}>HEAVY</span>}
                          </div>
                          <div>
                            <span style={{ fontSize:15,fontWeight:700,...css.mono,color:c }}>{s.pct.toFixed(1)}%</span>
                            <span style={{ fontSize:11,color:T.textTert,marginLeft:10 }}>{fmt$(s.pct/100*coreCapital)}</span>
                          </div>
                        </div>
                        {s.tickers.map(({ticker,pct})=>(
                          <div key={ticker} style={{ display:"flex",alignItems:"center",gap:8,marginBottom:5 }}>
                            <div style={{ width:5,height:5,borderRadius:"50%",background:tColor(ticker),flexShrink:0 }}/>
                            <span style={{ fontSize:11,...css.mono,color:tColor(ticker),width:48 }}>{ticker}</span>
                            <span style={{ fontSize:10,color:T.textTert,width:110,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap" }}>{tTheme(ticker)}</span>
                            <div style={{ flex:1,background:T.bgElevated,borderRadius:2,height:4,overflow:"hidden" }}>
                              <div style={{ height:"100%",borderRadius:2,width:`${(pct/s.pct)*100}%`,background:tColor(ticker) }}/>
                            </div>
                            <span style={{ fontSize:11,...css.mono,color:T.textSecond,width:32,textAlign:"right" }}>{pct}%</span>
                            <span style={{ fontSize:11,color:T.textTert,width:60,textAlign:"right" }}>{fmt$(pct/100*coreCapital)}</span>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* CORRELATION */}
              {activeTab==="correlation" && (
                <div>
                  <div style={{ ...css.card, padding:"14px 18px", marginBottom:12, display:"flex",justifyContent:"space-between",alignItems:"center" }}>
                    <div>
                      <div style={{ fontSize:12,color:T.textSecond }}>Beta-estimated correlation matrix {"\u2014"} not historical price data.</div>
                      <div style={{ fontSize:11,color:T.textTert,marginTop:2 }}>Will update automatically when Polygon.io is connected.</div>
                    </div>
                    <div style={{ display:"flex",gap:10 }}>
                      {([
                        ["\u22650.85",T.loss,"High"],["\u22650.65","#f59e0b","Mod"],
                        ["\u22650.40",T.accent,"Low"],["<0.40",T.profit,"Min"],
                      ] as [string, string, string][]).map(([r,c,l])=>(
                        <div key={l} style={{ display:"flex",alignItems:"center",gap:4 }}>
                          <div style={{ width:8,height:8,background:c,borderRadius:2 }}/>
                          <span style={{ fontSize:10,color:T.textTert }}>{l}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div style={{ overflowX:"auto", overflowY:"auto", maxHeight:700 }}>
                    <table style={{ borderCollapse:"separate", borderSpacing:3, width:"100%" }}>
                      <thead>
                        <tr>
                          <th style={{ width:80, position:"sticky", left:0, background:T.bgPrimary, zIndex:1 }}/>
                          {matT.map(t=>(
                            <th key={t} style={{ fontSize:11, fontWeight:700, ...css.mono, color:tColor(t), textAlign:"center", padding:"6px 0", minWidth:64, overflow:"hidden" }}>{t}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {matT.map((tA,i)=>(
                          <tr key={tA}>
                            <td style={{ fontSize:11, fontWeight:700, ...css.mono, color:tColor(tA), paddingRight:10, whiteSpace:"nowrap", position:"sticky", left:0, background:T.bgPrimary, zIndex:1 }}>{tA}</td>
                            {corrMatrix[i].map((c,j)=>{
                              const col=corrColor(c);
                              const isDiag=i===j;
                              return (
                                <td key={j} title={`${tA}\u2194${matT[j]}: ${c.toFixed(2)}`}
                                  style={{ minWidth:64, height:52, textAlign:"center", borderRadius:6, fontSize:11, fontWeight:700, ...css.mono,
                                    background:isDiag?T.bgElevated:col+"22", color:isDiag?T.textTert:col }}>
                                  {isDiag?"\u2014":c.toFixed(2)}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {matT.length < allTickers.length && (
                    <div style={{ fontSize:11,color:T.textTert,marginTop:10 }}>Showing {matT.length} of {allTickers.length} tickers. First 10 displayed.</div>
                  )}
                </div>
              )}
            </div>

            {/* ALERTS + RISK PANEL */}
            <div>
              <div style={{ ...css.label, marginBottom:12 }}>Risk alerts</div>
              <div style={{ ...css.card, padding:"4px 16px 8px", marginBottom:16 }}>
                {alerts.length===0
                  ? <div style={{ fontSize:12,color:T.textTert,padding:"16px 0",textAlign:"center" }}>No alerts</div>
                  : alerts.map((a,i)=><AlertRow key={i} {...a}/>)
                }
              </div>
              <div style={{ ...css.label, marginBottom:10 }}>Thresholds</div>
              <div style={{ ...css.card, padding:"14px 16px", marginBottom:16 }}>
                {[
                  { label:"Single stock",    watch:"> 18%",  cut:"> 25%",  color:T.accent },
                  { label:"Total Mag 7",     watch:"> 50%",  cut:"> 60%",  color:"#8b5cf6" },
                  { label:"One sector",      watch:"> 40%",  cut:"> 60%",  color:"#f59e0b" },
                  { label:"Portfolio beta",  watch:"> 1.5",  cut:"> 2.0",  color:"#f97316" },
                  { label:"Capital deployed",watch:"< 95%",  cut:"> 100%", color:T.profit  },
                ].map(r=>(
                  <div key={r.label} style={{ marginBottom:11 }}>
                    <div style={{ fontSize:11, fontWeight:600, color:r.color, marginBottom:5 }}>{r.label}</div>
                    <div style={{ display:"flex", gap:6 }}>
                      <span style={{ fontSize:10, padding:"2px 7px", borderRadius:4, background:"#f59e0b18", color:"#f59e0b" }}>Watch {r.watch}</span>
                      <span style={{ fontSize:10, padding:"2px 7px", borderRadius:4, background:T.loss+"18", color:T.loss }}>Reduce {r.cut}</span>
                    </div>
                  </div>
                ))}
              </div>
              <div style={{ ...css.label, marginBottom:10 }}>Quick guide</div>
              <div style={{ ...css.card, padding:"14px 16px", fontSize:11, color:T.textTert, lineHeight:2 }}>
                <div><span style={{color:T.textSecond}}>Click ticker</span> {"\u2014"} open chart</div>
                <div><span style={{color:T.textSecond}}>Double-click</span> {"\u2014"} rename symbol</div>
                <div><span style={{color:T.textSecond}}>{"\u25BC"} expand row</span> {"\u2014"} add entry, stop, target, thesis</div>
                <div><span style={{color:T.textSecond}}>Import CSV</span> {"\u2014"} load Fidelity positions</div>
                <div><span style={{color:T.textSecond}}>Drift %</span> {"\u2014"} triggers rebalance alert</div>
                <div><span style={{color:T.textSecond}}>Sliders</span> {"\u2014"} capped at remaining budget</div>
                <div style={{ marginTop:8, color:T.textTert, fontSize:10, lineHeight:1.6 }}>
                  Data persists in localStorage.<br/>
                  ETF weights: stockanalysis.com Jan{"\u2013"}Mar 2026.
                </div>
              </div>
            </div>

            {/* WATCHLIST PANEL (hidden when chart is open) */}
            {!chartTicker && (
              <div>
                <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:12 }}>
                  <div style={css.label}>Watchlist</div>
                  <button onClick={()=>{ setAddingWatch(w=>!w); setTimeout(()=>watchRef.current?.focus(),50); }}
                    style={{ background:T.accent+"18", border:`1px solid ${T.accent}33`, borderRadius:6, color:T.accent,
                      fontSize:11, fontWeight:600, padding:"4px 12px", cursor:"pointer", fontFamily:"inherit" }}>
                    + Add
                  </button>
                </div>
                {addingWatch && (
                  <div style={{ ...css.card, padding:"14px", marginBottom:12 }}>
                    {[
                      { ref:watchRef, val:wInput, set:(e: string)=>setWInput(e.toUpperCase()), p:"Ticker...", mono:true, max:6 },
                      { val:wNote,  set:(e: string)=>setWNote(e),  p:"Note / thesis..." },
                      { val:wAlert, set:(e: string)=>setWAlert(e.replace(/[^0-9.]/g,"")), p:"Alert price (optional)..." },
                    ].map((inp,i)=>(
                      <input key={i} ref={inp.ref||null} value={inp.val}
                        onChange={e=>inp.set(e.target.value)}
                        placeholder={inp.p} maxLength={inp.max}
                        style={{ width:"100%", background:T.bgDeep, border:`1px solid ${T.border}`, borderRadius:6,
                          color:T.textPrimary, fontSize:12,
                          fontFamily:inp.mono?"var(--font-mono, 'Space Mono',monospace)":"inherit",
                          padding:"8px 10px", outline:"none", marginBottom:6, boxSizing:"border-box",
                          textTransform:inp.mono?"uppercase":"none" }}
                        onFocus={e=>e.target.style.borderColor=T.accent}
                        onBlur={e=>e.target.style.borderColor=T.border}
                        onKeyDown={e=>{
                          if(e.key==="Escape"){ setAddingWatch(false); return; }
                          if(e.key==="Enter"&&i===2){
                            const t=wInput.trim(); if(!t)return;
                            setWatchlist(prev=>[...prev,{ticker:t,note:wNote.trim(),alert:wAlert?parseFloat(wAlert):null}]);
                            setWInput("");setWNote("");setWAlert("");setAddingWatch(false);
                          }
                        }}/>
                    ))}
                    <div style={{ display:"flex", gap:6 }}>
                      <button onClick={()=>{
                        const t=wInput.trim(); if(!t)return;
                        setWatchlist(prev=>[...prev,{ticker:t,note:wNote.trim(),alert:wAlert?parseFloat(wAlert):null}]);
                        setWInput("");setWNote("");setWAlert("");setAddingWatch(false);
                      }} style={{ flex:1, background:T.accent+"18", border:`1px solid ${T.accent}33`, borderRadius:6,
                        color:T.accent, fontSize:11, fontWeight:600, padding:"8px", cursor:"pointer", fontFamily:"inherit" }}>
                        Add to watchlist
                      </button>
                      <button onClick={()=>setAddingWatch(false)}
                        style={{ background:"none", border:`1px solid ${T.border}`, borderRadius:6,
                          color:T.textTert, fontSize:11, padding:"8px 12px", cursor:"pointer", fontFamily:"inherit" }}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {watchlist.length===0 && !addingWatch && (
                  <div style={{ fontSize:12, color:T.textTert, textAlign:"center", padding:"32px 0", fontStyle:"italic" }}>No stocks on watchlist</div>
                )}
                {watchlist.map((item,i)=>{
                  const color = tColor(item.ticker);
                  const inPort = allTickers.includes(item.ticker);
                  return (
                    <div key={i} style={{ ...css.card, marginBottom:8, borderLeft:`2px solid ${color}`, padding:"12px 14px", cursor:"pointer" }}
                      onClick={()=>setChartTicker(item.ticker)}>
                      <div style={{ display:"flex", alignItems:"flex-start", justifyContent:"space-between", marginBottom:5 }}>
                        <div>
                          <div style={{ display:"flex", alignItems:"center", gap:7, marginBottom:4 }}>
                            <span style={{ fontSize:13,fontWeight:700,...css.mono,color }}>{item.ticker}</span>
                            {inPort && <span style={{ fontSize:9,fontWeight:700,padding:"1px 5px",borderRadius:4, background:T.profit+"18", color:T.profit }}>IN PORTFOLIO</span>}
                          </div>
                          <SectorBadge ticker={item.ticker} small/>
                        </div>
                        <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                          {!inPort && (
                            <button onClick={(e)=>{
                              e.stopPropagation();
                              const cat=categories.find(c=>c.id!=="etf")||categories[0];
                              if(cat){
                                setPositions(prev=>{
                                  const total=Object.values(prev).reduce((s,v)=>s+v,0);
                                  return {...prev,[item.ticker]:prev[item.ticker]??Math.min(5,Math.max(0,100-total))};
                                });
                                setEntries(prev=>({...prev,[item.ticker]:prev[item.ticker]??{shares:0,entry:0,stop:0,target:0,note:""}}));
                                setCategories(prev=>prev.map(c=>c.id===cat.id&&!c.tickers.includes(item.ticker)?{...c,tickers:[...c.tickers,item.ticker]}:c));
                              }
                            }}
                              style={{ background:"none", border:`1px solid ${T.border}`, borderRadius:4, color:T.textTert,
                                fontSize:10, padding:"2px 8px", cursor:"pointer", fontFamily:"inherit", whiteSpace:"nowrap" }}
                              onMouseEnter={e=>{ e.currentTarget.style.borderColor=T.profit; e.currentTarget.style.color=T.profit; }}
                              onMouseLeave={e=>{ e.currentTarget.style.borderColor=T.border; e.currentTarget.style.color=T.textTert; }}>
                              + Portfolio
                            </button>
                          )}
                          <button onClick={(e)=>{ e.stopPropagation(); setWatchlist(prev=>prev.filter((_,j)=>j!==i)); }}
                            style={{ background:"none", border:"none", cursor:"pointer", color:T.textTert, fontSize:16, padding:"0 2px" }}
                            onMouseEnter={e=>e.currentTarget.style.color=T.loss}
                            onMouseLeave={e=>e.currentTarget.style.color=T.textTert}>{"\u00D7"}</button>
                        </div>
                      </div>
                      {item.note && <div style={{ fontSize:11, color:T.textSecond, lineHeight:1.5, marginBottom:item.alert?6:0 }}>{item.note}</div>}
                      {item.alert && (
                        <div style={{ display:"flex", alignItems:"center", gap:6, marginTop:4 }}>
                          <span style={{ fontSize:9, fontWeight:700, color:"#f59e0b", letterSpacing:"0.06em" }}>ALERT</span>
                          <span style={{ fontSize:12, ...css.mono, color:"#f59e0b" }}>${item.alert.toLocaleString()}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
                <div style={{ fontSize:10, color:T.textTert, marginTop:10, lineHeight:1.6 }}>
                  {connected ? "Live price alerts active." : "Live price alerts activate when backend is connected."}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Resize handle + TradingView chart panel */}
        {chartTicker && (
          <>
            <div
              onMouseDown={() => {
                resizing.current = true;
                const onMove = (e: MouseEvent) => {
                  if (!resizing.current) return;
                  const pct = 100 - (e.clientX / window.innerWidth) * 100;
                  setChartWidth(Math.max(25, Math.min(65, pct)));
                };
                const onUp = () => { resizing.current = false; document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
                document.addEventListener("mousemove", onMove);
                document.addEventListener("mouseup", onUp);
              }}
              style={{ width: 6, cursor: "col-resize", background: T.border, borderRadius: 3,
                flexShrink: 0, transition: "background 0.15s" }}
              onMouseEnter={e => e.currentTarget.style.background = T.accent}
              onMouseLeave={e => e.currentTarget.style.background = T.border}
            />
            <div style={{ width: `${chartWidth}%`, minWidth: 350, position: "sticky", top: 20, maxHeight: "calc(100vh - 40px)" }}>
            <div style={{ ...css.card, overflow: "hidden", height: "100%", display: "flex", flexDirection: "column" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center",
                padding: "8px 14px", borderBottom: `1px solid ${T.border}` }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <div style={{ width: 6, height: 6, borderRadius: "50%", background: tColor(chartTicker) }} />
                  <span style={{ fontSize: 13, fontWeight: 700, ...css.mono, color: tColor(chartTicker) }}>{chartTicker}</span>
                  <SectorBadge ticker={chartTicker} small />
                </div>
                <button onClick={() => setChartTicker(null)}
                  style={{ background: "none", border: `1px solid ${T.border}`, borderRadius: 6,
                    color: T.textTert, fontSize: 11, padding: "4px 10px", cursor: "pointer", fontFamily: "inherit" }}
                  onMouseEnter={e => e.currentTarget.style.color = T.textPrimary}
                  onMouseLeave={e => e.currentTarget.style.color = T.textTert}>
                  Close
                </button>
              </div>
              <div style={{ flex: 1, minHeight: 500 }}>
                <TradingChart symbol={chartTicker} fullscreenable />
              </div>
            </div>
          </div>
          </>
        )}
      </div>

      {/* CSV Import Modal */}
      {showImport && (
        <ConcentrationImport
          onImport={handleImport}
          onClose={() => setShowImport(false)}
          existingTickers={allTickers}
        />
      )}

      {/* Price Alert Toasts */}
      <AlertToast
        alerts={activeAlerts}
        onDismiss={dismissAlert}
        onSelectTicker={setChartTicker}
      />
    </div>
  );
}
