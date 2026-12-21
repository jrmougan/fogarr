// CSV del informe de costes (RF-MAN-42 b), generado en el navegador a partir de la respuesta.

/** Marca de orden de bytes: sin ella, las hojas de cálculo leen mal las tildes. */
const BOM = "\uFEFF";

/** Una celda que empieza así se ejecutaría como fórmula al abrir el fichero. */
const FORMULA = /^[=+\-@\t\r\n]/;

function cell(value: string): string {
  const safe = FORMULA.test(value) ? `'${value}` : value;
  return /[";\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Céntimos como número para una hoja de cálculo en español: «1234,50», sin moneda ni miles. */
export function csvAmount(cents: number): string {
  const absolute = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.trunc(absolute / 100)},${String(absolute % 100).padStart(2, "0")}`;
}

/** Los textos pasan por la protección de fórmulas; los importes (números) son nuestros. */
export function toCsv(header: readonly string[], rows: ReadonlyArray<{ label: string; cents: readonly number[] }>): string {
  const lines = [header.map(cell), ...rows.map((row) => [cell(row.label), ...row.cents.map(csvAmount)])];
  return `${BOM}${lines.map((line) => line.join(";")).join("\r\n")}\r\n`;
}

/** Descarga un texto generado aquí, sin pasar por el servidor. */
export function downloadCsv(filename: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  // Más tarde: algún navegador aún no ha empezado a leerlo al volver de `click()`.
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
