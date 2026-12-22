// Barras de importes por mes o por año, y la barra de proporción de una fila, en SVG a mano: la CSP de la
// web no admite estilos en línea. Quien las usa pone al lado la tabla o el importe con los mismos datos.

const WIDTH = 360;
const HEIGHT = 180;
const PLOT = { left: 52, right: 10, top: 12, bottom: 24 };
const PLOT_WIDTH = WIDTH - PLOT.left - PLOT.right;
const PLOT_HEIGHT = HEIGHT - PLOT.top - PLOT.bottom;
/** Etiquetas que caben en el eje sin pisarse. */
const MAX_LABELS = 12;

export interface Bar {
  key: string;
  /** Etiqueta corta del eje: «ene», «2026». */
  label: string;
  /** Nombre completo, para el `<title>`. */
  name: string;
  cents: number;
}

/** Tope redondo del eje (1, 2 o 5 por una potencia de diez), en céntimos; nunca cero. */
export function niceMax(cents: number): number {
  if (!(cents > 0)) return 100;
  const power = 10 ** Math.floor(Math.log10(cents));
  return ([1, 2, 5].find((step) => cents <= step * power) ?? 10) * power;
}

export function BarChart({ bars, alt, formatAxis, formatValue, testId }: { bars: readonly Bar[]; alt: string; formatAxis(cents: number): string; formatValue(cents: number): string; testId: string }) {
  if (bars.length === 0) return null;
  const high = niceMax(Math.max(...bars.map((bar) => bar.cents)));
  const band = PLOT_WIDTH / bars.length;
  const width = Math.min(28, band * 0.7);
  const base = PLOT.top + PLOT_HEIGHT;
  const tall = (cents: number) => (Math.max(0, cents) / high) * PLOT_HEIGHT;
  const every = Math.ceil(bars.length / MAX_LABELS);
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={alt} className="h-auto w-full max-w-md" data-testid={testId}>
      <g aria-hidden="true">
        {[0, high / 2, high].map((tick) => (
          <g key={tick}>
            <line x1={PLOT.left} x2={WIDTH - PLOT.right} y1={base - tall(tick)} y2={base - tall(tick)} className={tick === 0 ? "stroke-muted" : "stroke-border"} strokeWidth={1} />
            <text x={PLOT.left - 6} y={base - tall(tick) + 3} textAnchor="end" className="fill-muted text-[10px] tabular-nums">
              {formatAxis(tick)}
            </text>
          </g>
        ))}
      </g>
      {bars.map((bar, index) => (
        <g key={bar.key} data-bar={bar.key}>
          <rect x={PLOT.left + band * (index + 0.5) - width / 2} y={base - tall(bar.cents)} width={width} height={tall(bar.cents)} rx={Math.min(2, tall(bar.cents) / 2)} className="fill-chart-1">
            <title>{`${bar.name}: ${formatValue(bar.cents)}`}</title>
          </rect>
          {index % every === 0 ? (
            <text x={PLOT.left + band * (index + 0.5)} y={HEIGHT - 8} textAnchor="middle" aria-hidden="true" className="fill-muted text-[10px]">
              {bar.label}
            </text>
          ) : null}
        </g>
      ))}
    </svg>
  );
}

/** Parte del total (0 a 1) de una fila; el importe va escrito al lado. */
export function ShareBar({ ratio }: { ratio: number }) {
  return (
    <svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true" className="h-1.5 w-full">
      <rect x={0} y={0} width={100} height={4} className="fill-border" />
      <rect x={0} y={0} width={Math.max(0, Math.min(1, ratio || 0)) * 100} height={4} className="fill-chart-1" />
    </svg>
  );
}
