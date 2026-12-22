// CSV de Vehículos (docs/spec/05-vehiculos.md, RF-VEH-43): `;` como separador, coma decimal, UTF-8 con
// BOM y finales CRLF, lo que abre bien una hoja de cálculo en español. Puro: recibe filas ya resueltas.

export const CSV_BOM = "\ufeff";

/** Un texto que empieza como una fórmula lleva un apóstrofo delante: la hoja de cálculo no lo ejecuta. */
const neutralize = (value: string): string => (/^[=+\-@\t\r\n]/.test(value) ? `'${value}` : value);
const quoted = (value: string): string => (/[";\r\n\t]|^\s|\s$/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

/** Un número ya formateado con `decimalToCsv` no pasa por la protección: su signo es suyo. */
export type CsvCell = string | { number: string } | null;
export const csvLine = (cells: readonly CsvCell[]): string => `${cells.map((cell) => (cell === null ? "" : typeof cell === "string" ? quoted(neutralize(cell)) : cell.number)).join(";")}\r\n`;

/** Un entero con `decimals` decimales implícitos: 12345 céntimos → «123,45». */
export function decimalToCsv(value: number | null, decimals: number): CsvCell {
  if (value === null) return null;
  if (!Number.isSafeInteger(value)) throw new RangeError("decimalToCsv: no es un entero");
  const digits = String(Math.abs(value)).padStart(decimals + 1, "0");
  const whole = decimals === 0 ? digits : `${digits.slice(0, -decimals)},${digits.slice(-decimals)}`;
  return { number: `${value < 0 ? "-" : ""}${whole}` };
}
