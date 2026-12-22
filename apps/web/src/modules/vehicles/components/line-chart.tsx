// Una serie en el tiempo (consumo por tramo o cuentakilómetros), en SVG a mano: la CSP de la web no
// admite estilos en línea, así que todo va con atributos de presentación y clases. Quien la usa pone
// al lado la lista o la tabla con los mismos datos.

const WIDTH = 360;
const HEIGHT = 170;
const PLOT = { left: 56, right: 14, top: 14, bottom: 24 };
const PLOT_WIDTH = WIDTH - PLOT.left - PLOT.right;
const PLOT_HEIGHT = HEIGHT - PLOT.top - PLOT.bottom;

export interface ChartPoint {
  id: string;
  /** Fecha civil: el eje horizontal es proporcional al tiempo. */
  date: string;
  value: number;
}

const dayOf = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Con menos de dos puntos no hay nada que comparar: no se pinta. */
export function LineChart({ points, alt, formatAxis, formatPoint, formatDate, testId }: { points: readonly ChartPoint[]; alt: string; formatAxis(value: number): string; formatPoint(point: ChartPoint): string; formatDate(date: string): string; testId: string }) {
  const first = points[0];
  const last = points.at(-1);
  if (points.length < 2 || !first || !last) return null;
  const values = points.map((point) => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const range = high - low || Math.max(1, high * 0.1);
  const span = dayOf(last.date) - dayOf(first.date);
  // Todo en el mismo día: repartidos por orden.
  const x = (point: ChartPoint, index: number) => PLOT.left + PLOT_WIDTH * (span > 0 ? (dayOf(point.date) - dayOf(first.date)) / span : index / (points.length - 1));
  const y = (value: number) => PLOT.top + PLOT_HEIGHT * (1 - (value - low) / range);
  const ticks = high === low ? [low] : [low, low + range / 2, high];
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={alt} className="h-auto w-full max-w-md" data-testid={testId}>
      <g aria-hidden="true">
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={PLOT.left} x2={WIDTH - PLOT.right} y1={y(tick)} y2={y(tick)} className="stroke-border" strokeWidth={1} />
            <text x={PLOT.left - 6} y={y(tick) + 3} textAnchor="end" className="fill-muted text-[10px] tabular-nums">
              {formatAxis(tick)}
            </text>
          </g>
        ))}
        <text x={PLOT.left} y={HEIGHT - 8} className="fill-muted text-[10px]">
          {formatDate(first.date)}
        </text>
        <text x={WIDTH - PLOT.right} y={HEIGHT - 8} textAnchor="end" className="fill-muted text-[10px]">
          {formatDate(last.date)}
        </text>
      </g>
      <polyline points={points.map((point, index) => `${x(point, index)},${y(point.value)}`).join(" ")} fill="none" className="stroke-chart-1" strokeWidth={2} strokeLinejoin="round" />
      {points.map((point, index) => (
        <circle key={point.id} cx={x(point, index)} cy={y(point.value)} r={3} className="fill-chart-1">
          <title>{formatPoint(point)}</title>
        </circle>
      ))}
    </svg>
  );
}
