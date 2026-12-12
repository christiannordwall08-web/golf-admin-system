"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Interaktivt linjediagram i aktiestil: mjuk kurva med tonad yta, en pekare som följer musen eller fingret och visar exakt belopp och
 * datum, samt grön eller röd kurva beroende på om perioden gick upp eller ned. Ritas som SVG utan diagrambibliotek.
 * Tangentbord: tabba in i diagrammet och använd pil vänster/höger. Röd prick på tidslinjen = dagsavslut saknas.
 * Kurvan ritas upp en gång vid visning och vid byte av vy (inte för den som valt reducerad rörelse).
 */
export type StockPoint = {
  key: string;
  /** Text under axeln, t.ex. "12" eller "v. 41". */
  label: string;
  /** Rubrik i pekarens ruta, t.ex. "tor 12 okt 2026" eller "11–17 okt 2026". */
  title: string;
  values: Record<string, number | null>;
  missing?: boolean;
};

/**
 * Färg per sak, aldrig per trend: golfshop = grön, rangen = blå, summan av flera = neutral (se components/ui/entity-colors.ts).
 * "second" och "third" är äldre namn för golfshop och rangen.
 */
export type StockLine = { key: string; label: string; tone?: "main" | "golfshop" | "range" | "second" | "third" };
export type StockView = { id: string; label: string; lines: StockLine[]; /** Skäl till att vyn inte kan visas (t.ex. vinst som inte kan beräknas). */ unavailable?: string };

/** Startbredd innan den verkliga bredden är uppmätt. Ritytan följer sedan behållarens bredd (1 enhet = 1 pixel), så texten blir aldrig förminskad på telefon. */
const W0 = 720;
const H = 280;
const PAD = { top: 20, right: 16, bottom: 34, left: 56 };

const kr = (ore: number) => `${Math.round(ore / 100).toLocaleString("sv-SE")} kr`;
const shortKr = (ore: number) => {
  const v = Math.abs(ore) / 100;
  const s = v >= 1_000_000 ? `${(v / 1_000_000).toLocaleString("sv-SE", { maximumFractionDigits: 1 })} mn` : v >= 1000 ? `${Math.round(v / 1000).toLocaleString("sv-SE")} tkr` : `${Math.round(v)} kr`;
  return ore < 0 ? `−${s}` : s;
};

function niceStep(range: number): number {
  const exp = 10 ** Math.floor(Math.log10(range / 3 || 1));
  const n = range / 3 / exp;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * exp;
}

/** Mjuk kurva genom punkterna (monoton kubisk interpolation, så kurvan aldrig svänger över eller under data). */
function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0].x},${pts[0].y}`;
  const n = pts.length;
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1].x - pts[i].x);
    m.push((pts[i + 1].y - pts[i].y) / (pts[i + 1].x - pts[i].x || 1));
  }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
  t.push(m[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      t[i] = k * a * m[i];
      t[i + 1] = k * b * m[i];
    }
  }
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i];
    d += `C${pts[i].x + h / 3},${pts[i].y + (t[i] * h) / 3} ${pts[i + 1].x - h / 3},${pts[i + 1].y - (t[i + 1] * h) / 3} ${pts[i + 1].x},${pts[i + 1].y}`;
  }
  return d;
}

const TONE_CLASS = {
  golfshop: { stroke: "stroke-brand-600", fill: "fill-brand-600", dot: "bg-brand-600", text: "text-brand-700" },
  range: { stroke: "stroke-info-700", fill: "fill-info-700", dot: "bg-info-700", text: "text-info-700" },
  total: { stroke: "stroke-stone-600", fill: "fill-stone-600", dot: "bg-stone-600", text: "text-stone-700" },
} as const;

export function StockChart({ title, points, views, emptyText = "Inga dagsavslut att visa för perioden." }: { title: string; points: StockPoint[]; views: StockView[]; emptyText?: string }) {
  const uid = useId().replace(/:/g, "");
  const [viewId, setViewId] = useState(views[0].id);
  const [hover, setHover] = useState<number | null>(null);
  const [W, setW] = useState(W0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const view = views.find((v) => v.id === viewId) ?? views[0];

  // Ritytan har samma bredd som sidan, så att etiketterna alltid visas i sin egentliga storlek (12 px).
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setW(Math.max(260, Math.round(el.getBoundingClientRect().width)));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [points.length, view.id, view.unavailable]);

  const geo = useMemo(() => {
    const n = points.length;
    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;
    const all = view.lines.flatMap((l) => points.map((p) => p.values[l.key])).filter((v): v is number => v !== null && v !== undefined);
    const hasData = all.length > 0;
    let lo = hasData ? Math.min(0, ...all) : 0;
    let hi = hasData ? Math.max(0, ...all) : 1;
    if (hi === lo) hi = lo + 100;
    const step = niceStep(hi - lo);
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;
    const x = (i: number) => PAD.left + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const y = (v: number) => PAD.top + plotH - ((v - lo) / (hi - lo)) * plotH;
    const ticks: number[] = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);
    const lines = view.lines.map((l) => {
      // Kurvan bryts där ett värde saknas (en dag utan avslut ritas aldrig som noll).
      const segments: { x: number; y: number; i: number }[][] = [];
      let cur: { x: number; y: number; i: number }[] = [];
      points.forEach((p, i) => {
        const v = p.values[l.key];
        if (v === null || v === undefined) {
          if (cur.length) segments.push(cur);
          cur = [];
        } else cur.push({ x: x(i), y: y(v), i });
      });
      if (cur.length) segments.push(cur);
      const flat = segments.flat();
      const first = points.find((p) => p.values[l.key] != null)?.values[l.key] ?? 0;
      const last = [...points].reverse().find((p) => p.values[l.key] != null)?.values[l.key] ?? 0;
      return { line: l, segments, up: last >= first, flat };
    });
    return { n, plotW, plotH, x, y, ticks, lines, hasData, zeroY: y(0) };
  }, [points, view, W]);

  if (points.length === 0) return <p className="py-10 text-center text-sm text-ink-muted">{emptyText}</p>;

  // En färg per sak: ingen röd/grön efter om kurvan gått upp eller ned (röd är bara för fel, som saknade dagsavslut).
  const toneOf = (l: StockLine) =>
    l.tone === "range" || l.tone === "third" ? TONE_CLASS.range : l.tone === "golfshop" || l.tone === "second" ? TONE_CLASS.golfshop : view.lines.length > 1 ? TONE_CLASS.total : TONE_CLASS.golfshop;
  // Så många etiketter som får plats utan att trängas (ca 46 px per etikett).
  const labelEvery = Math.max(1, Math.ceil(geo.n / Math.max(2, Math.floor(geo.plotW / 46))));
  const h = hover !== null && hover < geo.n ? hover : null;

  const moveTo = (clientX: number, rect: DOMRect) => {
    const px = ((clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - PAD.left) / geo.plotW) * (geo.n - 1));
    setHover(Math.min(geo.n - 1, Math.max(0, i)));
  };
  const hp = h === null ? null : points[h];
  const tipLeft = h === null ? 0 : (geo.x(h) / W) * 100;

  return (
    <figure className="m-0">
      <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label={`Vy för ${title}`}>
        {views.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-pressed={v.id === view.id}
            onClick={() => {
              setViewId(v.id);
              setHover(null);
            }}
            className={cn("rounded-full px-3 py-1 text-sm font-medium transition-colors", v.id === view.id ? "bg-brand-700 text-white" : "border border-line bg-white text-ink-muted hover:bg-brand-50")}
          >
            {v.label}
          </button>
        ))}
        {view.lines.length > 1 ? (
          <span className="ml-auto flex flex-wrap items-center gap-3 text-xs text-ink-muted">
            {view.lines.map((l) => (
              <span key={l.key} className="inline-flex items-center gap-1.5">
                <span className={cn("inline-block size-2 rounded-full", toneOf(l).dot)} aria-hidden />
                {l.label}
              </span>
            ))}
          </span>
        ) : null}
      </div>

      {view.unavailable ? (
        <div className="flex min-h-48 flex-col items-center justify-center rounded-lg border border-dashed border-warning-200 bg-warning-50 px-6 py-10 text-center">
          <p className="text-sm font-semibold text-warning-700">Kan inte beräknas</p>
          <p className="mt-1 max-w-md text-sm text-warning-700">{view.unavailable}</p>
        </div>
      ) : !geo.hasData ? (
        <p className="py-10 text-center text-sm text-ink-muted">{emptyText}</p>
      ) : (
        <div className="relative" ref={wrapRef}>
          <svg
            key={view.id}
            viewBox={`0 0 ${W} ${H}`}
            className="h-auto w-full touch-pan-y select-none outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            role="img"
            tabIndex={0}
            aria-label={`${title}, ${view.label}. Använd pilarna för att läsa av enskilda punkter.`}
            onPointerMove={(e) => moveTo(e.clientX, e.currentTarget.getBoundingClientRect())}
            onMouseMove={(e) => moveTo(e.clientX, e.currentTarget.getBoundingClientRect())}
            onPointerDown={(e) => moveTo(e.clientX, e.currentTarget.getBoundingClientRect())}
            onPointerLeave={() => setHover(null)}
            onMouseLeave={() => setHover(null)}
            onBlur={() => setHover(null)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") setHover((h0) => Math.min(geo.n - 1, (h0 ?? -1) + 1));
              else if (e.key === "ArrowLeft") setHover((h0) => Math.max(0, (h0 ?? geo.n) - 1));
              else if (e.key === "Escape") setHover(null);
              else return;
              e.preventDefault();
            }}
          >
            <defs>
              {geo.lines.map((l, k) => (
                <linearGradient key={l.line.key} id={`${uid}g${k}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopOpacity="0.22" stopColor="currentColor" className={toneOf(l.line).text} />
                  <stop offset="100%" stopOpacity="0" stopColor="currentColor" className={toneOf(l.line).text} />
                </linearGradient>
              ))}
            </defs>

            {geo.ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={W - PAD.right} y1={geo.y(t)} y2={geo.y(t)} className={t === 0 ? "stroke-ink-muted/40" : "stroke-line"} strokeWidth={1} strokeDasharray={t === 0 ? undefined : "2 5"} />
                <text x={PAD.left - 10} y={geo.y(t)} dy="0.32em" textAnchor="end" className="fill-ink-muted text-xs tabular-nums">{shortKr(t)}</text>
              </g>
            ))}
            {points.map((p, i) =>
              i % labelEvery === 0 || i === geo.n - 1 ? (
                <text key={p.key} x={geo.x(i)} y={H - 12} textAnchor="middle" className="fill-ink-muted text-xs">{p.label}</text>
              ) : null,
            )}

            {/* Röd prick på tidslinjen: dagsavslut saknas */}
            {points.map((p, i) => (p.missing ? <circle key={`m${p.key}`} cx={geo.x(i)} cy={H - PAD.bottom + 4} r={3.5} className="fill-danger-600" /> : null))}

            {geo.lines.map((l, k) => {
              const cls = toneOf(l.line);
              const first = k === 0 && view.lines.length === 1;
              return (
                <g key={l.line.key}>
                  {(first || (k === 0 && l.line.tone !== "second")) &&
                    l.segments.map((seg, si) =>
                      seg.length > 1 ? (
                        <path
                          key={`a${si}`}
                          d={`${smoothPath(seg)}L${seg[seg.length - 1].x},${geo.zeroY}L${seg[0].x},${geo.zeroY}Z`}
                          fill={`url(#${uid}g${k})`}
                          className="stock-fade"
                        />
                      ) : null,
                    )}
                  {l.segments.map((seg, si) =>
                    seg.length > 1 ? (
                      <path key={`l${si}`} d={smoothPath(seg)} fill="none" pathLength={1} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className={cn(cls.stroke, "stock-draw")} />
                    ) : (
                      <circle key={`l${si}`} cx={seg[0].x} cy={seg[0].y} r={3.5} className={cls.fill} />
                    ),
                  )}
                </g>
              );
            })}

            {h !== null ? (
              <g pointerEvents="none">
                <line x1={geo.x(h)} x2={geo.x(h)} y1={PAD.top} y2={H - PAD.bottom} className="stroke-ink-muted/50" strokeWidth={1} strokeDasharray="3 4" />
                {geo.lines.map((l) => {
                  const v = points[h].values[l.line.key];
                  return v === null || v === undefined ? null : <circle key={l.line.key} cx={geo.x(h)} cy={geo.y(v)} r={5} strokeWidth={2.5} className={cn(toneOf(l.line).fill, "stroke-white")} />;
                })}
              </g>
            ) : null}
          </svg>

          {hp ? (
            <div
              className="pointer-events-none absolute top-0 z-10 w-max min-w-40 max-w-[16rem] rounded-xl border border-line bg-white/95 px-3 py-2 text-xs shadow-card backdrop-blur"
              style={{ left: `${tipLeft}%`, transform: `translateX(${tipLeft > 60 ? "calc(-100% - 12px)" : "12px"})` }}
              role="status"
            >
              <p className="font-medium text-ink">{hp.title}</p>
              {view.lines.map((l) => {
                const v = hp.values[l.key];
                return (
                  <p key={l.key} className="mt-1 flex items-center justify-between gap-4 tabular-nums">
                    <span className="inline-flex items-center gap-1.5 text-ink-muted"><span className={cn("inline-block size-2 rounded-full", toneOf(l).dot)} aria-hidden />{l.label}</span>
                    <span className={cn("font-semibold", v === null || v === undefined ? "text-ink-muted" : v < 0 ? "text-danger-700" : "text-ink")}>{v === null || v === undefined ? "–" : kr(v)}</span>
                  </p>
                );
              })}
              {hp.missing ? <p className="mt-1 font-medium text-danger-700">Dagsavslut saknas</p> : null}
            </div>
          ) : null}
        </div>
      )}
      {!view.unavailable && geo.hasData ? (
        <details className="mt-3 text-sm">
          <summary className="inline-flex min-h-10 cursor-pointer items-center rounded-lg px-1 font-medium text-brand-700 hover:underline">Visa som tabell</summary>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-64 border-collapse text-left tabular-nums">
              <caption className="sr-only">{title}, {view.label}</caption>
              <thead>
                <tr className="border-b border-line text-xs text-ink-muted">
                  <th scope="col" className="py-1.5 pr-3 font-medium">Period</th>
                  {view.lines.map((l) => (
                    <th key={l.key} scope="col" className="px-2 py-1.5 text-right font-medium">{l.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {points.map((p) => (
                  <tr key={p.key} className="border-b border-line/60">
                    <th scope="row" className="py-1.5 pr-3 font-normal">{p.title}{p.missing ? " (dagsavslut saknas)" : ""}</th>
                    {view.lines.map((l) => {
                      const v = p.values[l.key];
                      return <td key={l.key} className="px-2 py-1.5 text-right">{v === null || v === undefined ? "–" : kr(v)}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
      <figcaption className="sr-only">
        {title}: {points.length} punkter. Högsta {kr(Math.max(...points.flatMap((p) => view.lines.map((l) => p.values[l.key]).filter((v): v is number => v != null)), 0))}.
      </figcaption>
    </figure>
  );
}
