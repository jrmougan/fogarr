// Barras por año de un contrato (RF-MAN-47 b), en SVG a mano: la CSP de la web no admite estilos en
// línea, así que todo va con atributos de presentación y clases. Coste y consumo tienen unidades
// distintas y van en gráficas separadas, nunca con dos ejes. Quien la usa pone al lado la tabla
// con los mismos datos.

const WIDTH = 360;
const HEIGHT = 170;
const PLOT = { left: 52, right: 10, top: 20, bottom: 24 };
const PLOT_WIDTH = WIDTH - PLOT.left - PLOT.right;
const PLOT_HEIGHT = HEIGHT - PLOT.top - PLOT.bottom;
const BASE = PLOT.top + PLOT_HEIGHT;

/** Tope «redondo» del eje (1, 2 o 5 por una potencia de diez); nunca cero. */
export function axisMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 100;
  const power = 10 ** Math.floor(Math.log10(value));
  const lead = value / power;
  return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * power;
}

export interface YearBar {
  year: number;
  value: number;
}

export function YearBars({ bars, alt, tone, formatAxis, formatValue, testId }: { bars: readonly YearBar[]; alt: string; tone: "cost" | "consumption"; formatAxis(value: number): string; formatValue(value: number): string; testId: string }) {
  const high = axisMax(Math.max(0, ...bars.map((bar) => bar.value)));
  const band = PLOT_WIDTH / Math.max(1, bars.length);
  const width = Math.min(28, band * 0.6);
  // Con muchos años, los rótulos de cada barra se pisarían: quedan el eje, el `<title>` y la tabla.
  const labelled = bars.length <= 5;
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={alt} className="h-auto w-full max-w-md" data-testid={testId}>
      <g aria-hidden="true">
        {[0, high / 2, high].map((tick) => {
          const y = BASE - (tick / high) * PLOT_HEIGHT;
          return (
            <g key={tick}>
              <line x1={PLOT.left} x2={WIDTH - PLOT.right} y1={y} y2={y} className={tick === 0 ? "stroke-muted" : "stroke-border"} strokeWidth={1} />
              <text x={PLOT.left - 6} y={y + 3} textAnchor="end" className="fill-muted text-[10px] tabular-nums">
                {formatAxis(tick)}
              </text>
            </g>
          );
        })}
      </g>
      {bars.map((bar, index) => {
        const center = PLOT.left + band * (index + 0.5);
        const height = (Math.max(0, bar.value) / high) * PLOT_HEIGHT;
        return (
          <g key={bar.year} data-year={bar.year}>
            <rect x={center - width / 2} y={BASE - height} width={width} height={height} rx={Math.min(3, height / 2)} className={tone === "cost" ? "fill-chart-1" : "fill-chart-2"}>
              <title>{`${bar.year}: ${formatValue(bar.value)}`}</title>
            </rect>
            {labelled ? (
              <text x={center} y={BASE - height - 5} textAnchor="middle" aria-hidden="true" className="fill-text text-[10px] tabular-nums">
                {formatAxis(bar.value)}
              </text>
            ) : null}
            <text x={center} y={HEIGHT - 8} textAnchor="middle" aria-hidden="true" className="fill-muted text-[10px]">
              {bar.year}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
