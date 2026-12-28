/**
 * Enkelt stapeldiagram, ritat på servern som SVG (inget diagrambibliotek, inget JavaScript i webbläsaren).
 * En serie, en axel. Hovra eller tabba till en stapel för exakt värde; "Visa som tabell" ger samma siffror som text.
 * Staplarna växer fram en gång vid visning, utom för den som valt reducerad rörelse (globals.css).
 */
export type BarDatum = {
  key: string;
  label: string;
  value: number | null;
  detail?: string;
  /** Uppgiften saknas men borde finnas (t.ex. dagsavslut för en dag med pass): ritas som en streckad linje. Framtida och stängda dagar lämnas tomma.
   * Utelämnat: som förut (null ritas streckat), för diagram som inte skiljer på saknat och inte ännu. */
  missing?: boolean;
};

/**
 * Två storlekar: bred för dator och surfplatta, smal (färre etiketter) för telefon. SVG-text skalas med bredden,
 * så i en bred viewBox på en 300 px bred telefon blir 11 px text bara cirka 5 px. Den smala har nästan skala 1.
 */
const WIDE = { W: 640, H: 220 };
const NARROW = { W: 340, H: 210 };
const PAD = { top: 18, right: 8, bottom: 28, left: 56 };

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  const n = v / exp;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * exp;
}

/** Stapel med rundade hörn (4 px) bara i dataänden, rak mot baslinjen. */
function barPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export function BarChart({
  data,
  title,
  formatValue,
  formatAxis = formatValue,
  emptyText = "Ingen data för perioden.",
  labelEvery = 1,
}: {
  data: BarDatum[];
  title: string;
  formatValue: (v: number) => string;
  formatAxis?: (v: number) => string;
  emptyText?: string;
  /** Visa var n:te etikett på x-axeln (för många dagar). */
  labelEvery?: number;
}) {
  const values = data.map((d) => d.value ?? 0);
  const max = niceMax(Math.max(0, ...values));
  if (values.every((v) => v === 0)) return <p className="py-8 text-center text-sm text-ink-muted">{emptyText}</p>;
  const peak = values.indexOf(Math.max(...values));
  const ticks = [0, max / 2, max];

  const svg = ({ W, H }: { W: number; H: number }, every: number, className: string) => {
    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;
    const slot = plotW / data.length;
    const gap = Math.max(1, slot * 0.25);
    const barW = Math.max(1.5, slot - gap);
    const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
    return (
      <svg viewBox={`0 0 ${W} ${H}`} className={className} role="img" aria-label={`${title}. Högsta värde ${formatValue(values[peak])} (${data[peak].label}).`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="stroke-line" strokeWidth={1} strokeDasharray={t === 0 ? undefined : "2 4"} />
            <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-ink-muted text-[11px] tabular-nums">{formatAxis(t)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const v = d.value ?? 0;
          const x = PAD.left + i * slot + gap / 2;
          const h = Math.max(0, PAD.top + plotH - y(v));
          const label = `${d.label}: ${d.value === null ? (d.missing ? "saknas" : "ingen uppgift") : formatValue(v)}${d.detail ? ` · ${d.detail}` : ""}`;
          return (
            <g key={d.key} tabIndex={0} aria-label={label} className="group outline-none">
              <title>{label}</title>
              {/* Träffytan är hela kolumnen, större än stapeln. */}
              <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={plotH} fill="transparent" />
              {h > 0 ? (
                <path d={barPath(x, y(v), barW, h)} className="chart-bar fill-brand-500 group-hover:fill-brand-700 group-focus-visible:fill-brand-700" style={{ animationDelay: `${Math.min(i * 18, 400)}ms` }} />
              ) : (d.missing ?? d.value === null) ? (
                <line x1={x} x2={x + barW} y1={PAD.top + plotH - 1} y2={PAD.top + plotH - 1} className="stroke-ink-muted" strokeWidth={2} strokeDasharray="2 2" />
              ) : null}
              {i === peak ? <text x={x + barW / 2} y={y(v) - 6} textAnchor="middle" className="fill-ink text-[11px] font-semibold tabular-nums">{formatAxis(v)}</text> : null}
              {i % every === 0 ? <text x={x + barW / 2} y={H - 10} textAnchor="middle" className="fill-ink-muted text-[11px]">{d.label}</text> : null}
            </g>
          );
        })}
      </svg>
    );
  };

  // Telefon: högst cirka sex etiketter på x-axeln.
  const narrowEvery = Math.max(labelEvery, Math.ceil(data.length / 6));
  return (
    <figure className="m-0">
      {svg(NARROW, narrowEvery, "h-auto w-full sm:hidden")}
      {svg(WIDE, labelEvery, "hidden h-auto w-full sm:block")}
      <details className="mt-1 text-sm">
        <summary className="cursor-pointer text-xs text-ink-muted">Visa som tabell</summary>
        <table className="mt-2 w-full text-sm">
          <thead><tr><th className="py-1 text-left font-medium">{title}</th><th className="py-1 text-right font-medium">Värde</th></tr></thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.key} className="border-t border-line"><td className="py-1">{d.label}{d.detail ? <span className="text-ink-muted"> · {d.detail}</span> : null}</td><td className="py-1 text-right tabular-nums">{d.value === null ? "–" : formatValue(d.value)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
