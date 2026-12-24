// Gráficos de la analítica de Gastos (RF-GAS-55), dibujados a mano en SVG. La CSP de la web
// no admite estilos en línea: todo va con atributos de presentación de SVG (geometría) y
// clases (color). Cada gráfico es una imagen con su texto alternativo; quien lo usa pone al
// lado la tabla con los mismos datos. Cada marca lleva un `<title>` con su valor exacto.

const WIDTH = 360;
const HEIGHT = 200;
const PLOT = { left: 46, right: 10, top: 12, bottom: 24 };
const PLOT_WIDTH = WIDTH - PLOT.left - PLOT.right;
const PLOT_HEIGHT = HEIGHT - PLOT.top - PLOT.bottom;

/** Tope «redondo» del eje (1, 2 o 5 por una potencia de diez), en céntimos; nunca cero. */
export function niceMax(cents: number): number {
  if (!Number.isFinite(cents) || cents <= 0) return 100;
  const power = 10 ** Math.floor(Math.log10(cents));
  const lead = cents / power;
  return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * power;
}

/** Barra vertical apoyada en la base, con las esquinas de arriba redondeadas. */
export function barPath(x: number, base: number, width: number, height: number, radius = 3): string {
  const tall = Math.max(0, height);
  const r = Math.min(radius, width / 2, tall);
  const top = base - tall;
  return `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + width - r}Q${x + width},${top} ${x + width},${top + r}V${base}Z`;
}

/** Posición vertical de un valor en una escala lineal `[low, high]`. */
export function scaleY(value: number, low: number, high: number): number {
  const span = high - low;
  return PLOT.top + PLOT_HEIGHT - (span <= 0 ? 0 : ((value - low) / span) * PLOT_HEIGHT);
}

/** Con más de un año no caben todos los meses en el eje: se rotula uno de cada tres, el último siempre. */
export function showsLabel(index: number, count: number): boolean {
  return count <= 12 || (count - 1 - index) % 3 === 0;
}

function Axis({ ticks, low, high, format }: { ticks: readonly number[]; low: number; high: number; format(cents: number): string }) {
  return (
    <g aria-hidden="true">
      {ticks.map((tick) => {
        const y = scaleY(tick, low, high);
        return (
          <g key={tick}>
            <line x1={PLOT.left} x2={WIDTH - PLOT.right} y1={y} y2={y} className={tick === 0 ? "stroke-muted" : "stroke-border"} strokeWidth={1} />
            <text x={PLOT.left - 6} y={y + 3} textAnchor="end" className="fill-muted text-[10px] tabular-nums">
              {format(tick)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export interface MonthlyBar {
  key: string;
  /** Etiqueta corta del eje («ene»). */
  label: string;
  /** Nombre completo, para el `<title>` de cada barra. */
  name: string;
  totalCents: number;
  shareCents: number;
}

/**
 * Barras agrupadas por mes: el total del hogar y la parte de quien mira. Un solo eje, en la
 * moneda del hogar. La leyenda (fuera, en HTML) nombra las dos series; no dependen solo del
 * color: van siempre en el mismo orden y cada barra dice su serie en el `<title>`.
 */
export function MonthlyBars({ months, alt, totalLabel, mineLabel, formatAxis, formatValue }: { months: readonly MonthlyBar[]; alt: string; totalLabel: string; mineLabel: string; formatAxis(cents: number): string; formatValue(cents: number): string }) {
  const high = niceMax(Math.max(0, ...months.map((month) => Math.max(month.totalCents, month.shareCents))));
  const band = PLOT_WIDTH / Math.max(1, months.length);
  const bar = Math.min(16, Math.max(3, band * 0.3));
  const base = scaleY(0, 0, high);
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={alt} className="h-auto w-full max-w-2xl" data-testid="chart-monthly">
      <Axis ticks={[0, high / 2, high]} low={0} high={high} format={formatAxis} />
      {months.map((month, index) => {
        const center = PLOT.left + band * (index + 0.5);
        return (
          <g key={month.key} data-month={month.key}>
            <path d={barPath(center - bar - 1, base, bar, base - scaleY(month.totalCents, 0, high))} className="fill-chart-1">
              <title>{`${month.name} · ${totalLabel}: ${formatValue(month.totalCents)}`}</title>
            </path>
            <path d={barPath(center + 1, base, bar, base - scaleY(month.shareCents, 0, high))} className="fill-chart-2">
              <title>{`${month.name} · ${mineLabel}: ${formatValue(month.shareCents)}`}</title>
            </path>
            {showsLabel(index, months.length) ? (
              <text x={center} y={HEIGHT - 8} textAnchor="middle" aria-hidden="true" className="fill-muted text-[10px]">
                {month.label}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

export interface BalancePoint {
  key: string;
  label: string;
  name: string;
  balanceCents: number;
}

/**
 * Línea del saldo al cierre de cada mes, con el cero marcado: por encima te deben, por debajo
 * debes. Una sola serie: no lleva leyenda. El último punto va rotulado con su valor.
 */
export function BalanceLine({ points, alt, formatAxis, formatValue }: { points: readonly BalancePoint[]; alt: string; formatAxis(cents: number): string; formatValue(cents: number): string }) {
  const values = points.map((point) => point.balanceCents);
  const highest = Math.max(0, ...values);
  const lowest = Math.min(0, ...values);
  const high = highest > 0 || lowest === 0 ? niceMax(highest) : 0;
  const low = lowest < 0 ? -niceMax(-lowest) : 0;
  const band = PLOT_WIDTH / Math.max(1, points.length);
  const xOf = (index: number) => PLOT.left + band * (index + 0.5);
  const yOf = (value: number) => scaleY(value, low, high);
  const last = points.at(-1);
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={alt} className="h-auto w-full max-w-2xl" data-testid="chart-balance">
      <Axis ticks={[...new Set([low, 0, high])]} low={low} high={high} format={formatAxis} />
      <polyline points={points.map((point, index) => `${xOf(index)},${yOf(point.balanceCents)}`).join(" ")} className="fill-none stroke-chart-1" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {points.map((point, index) => (
        <g key={point.key} data-month={point.key}>
          <circle cx={xOf(index)} cy={yOf(point.balanceCents)} r={4} className="fill-chart-1 stroke-surface" strokeWidth={2}>
            <title>{`${point.name}: ${formatValue(point.balanceCents)}`}</title>
          </circle>
          {showsLabel(index, points.length) ? (
            <text x={xOf(index)} y={HEIGHT - 8} textAnchor="middle" aria-hidden="true" className="fill-muted text-[10px]">
              {point.label}
            </text>
          ) : null}
        </g>
      ))}
      {last ? (
        <text x={xOf(points.length - 1) - 8} y={yOf(last.balanceCents) + (yOf(last.balanceCents) < PLOT.top + 16 ? 16 : -9)} textAnchor="end" aria-hidden="true" className="fill-text text-[11px] font-medium tabular-nums">
          {formatValue(last.balanceCents)}
        </text>
      ) : null}
    </svg>
  );
}

/** Barra horizontal de proporción (0 a 1) para una fila de lista; el valor va escrito al lado. */
export function ShareBar({ ratio }: { ratio: number }) {
  const width = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0)) * 100;
  return (
    <svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true" className="h-1.5 w-full">
      <rect x={0} y={0} width={100} height={4} className="fill-border" />
      <rect x={0} y={0} width={width} height={4} className="fill-chart-1" />
    </svg>
  );
}
