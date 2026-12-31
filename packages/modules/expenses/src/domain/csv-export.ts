// Exportación CSV de gastos (docs/spec/02-gastos.md, RF-GAS-54). Puro: recibe filas ya
// resueltas (nombres, importes en céntimos) y devuelve texto. Separador `,`, decimales con
// punto, fechas civiles `YYYY-MM-DD`, comillas según RFC 4180 y finales de línea CRLF.
//
// Lo que se exporta lo abre una hoja de cálculo: TODA celda pasa por `neutralizeFormula`.

import { PURCHASE_FIELDS, type Purchase } from "./purchase";

/** Columnas fijas, en este orden (CA1): las siete de killbill y `etiquetas`. */
export const EXPORT_BASE_COLUMNS = ["fecha", "descripcion", "importe", "categoria", "pagado_por", "mi_parte", "notas", "etiquetas"] as const;
/** Datos de la compra: SIEMPRE las últimas, para no mover las que ya usaba una hoja de cálculo. */
export const EXPORT_PURCHASE_COLUMNS = ["comercio", "direccion_comercio", "nif_comercio", "numero_ticket", "hora_compra"] as const;
/** Columna que distingue gastos de pagos, detrás de las partes; solo con `includeSettlements`. */
export const EXPORT_KIND_COLUMN = "tipo";
export const EXPORT_KIND_EXPENSE = "gasto";
export const EXPORT_KIND_SETTLEMENT = "liquidacion";
/** Prefijo de la columna con la parte de cada participante. */
export const EXPORT_SHARE_PREFIX = "parte_";
export const CSV_BOM = "\ufeff";
/** Gastos que caben en una exportación; con más hay que acotar las fechas. */
export const EXPORT_MAX_EXPENSES = 50_000;

/**
 * Inyección de fórmulas (CA3): una celda que empieza por `=`, `+`, `-`, `@`, tabulador o
 * retorno de carro (o salto de línea) lleva un apóstrofo delante, y la hoja de cálculo la
 * trata como texto. El apóstrofo forma parte del fichero: quien lo vuelva a leer lo verá.
 */
export function neutralizeFormula(value: string): string {
  return /^[=+\-@\t\r\n]/.test(value) ? `'${value}` : value;
}

/** Una celda: neutralizada y, si lleva comillas, separadores, saltos de línea o espacios en los extremos, entre comillas dobles (RFC 4180). */
export function csvCell(value: string): string {
  const safe = neutralizeFormula(value);
  return /[",;\r\n\t]|^\s|\s$/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function csvLine(cells: readonly string[]): string {
  return `${cells.map(csvCell).join(",")}\r\n`;
}

/** Céntimos → «12.34», con enteros. Los importes exportados nunca son negativos. */
export function centsToCsv(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError("centsToCsv: céntimos no enteros");
  const absolute = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.trunc(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}

/** Nombre de miembro → trozo de nombre de columna: sin saltos de línea ni caracteres de control. */
function columnName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
}

/** `parte_<miembro>` de cada participante; dos miembros con el mismo nombre se distinguen con `_2`, `_3`… */
export function shareColumns(members: ReadonlyArray<{ id: string; displayName: string }>): Array<{ memberId: string; column: string }> {
  const used = new Map<string, number>();
  return members.map((member) => {
    const base = `${EXPORT_SHARE_PREFIX}${columnName(member.displayName)}`;
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    return { memberId: member.id, column: count === 1 ? base : `${base}_${count}` };
  });
}

export interface ExportExpenseRow {
  date: string;
  description: string;
  amountCents: number;
  category: string;
  paidBy: string;
  notes: string | null;
  tags: readonly string[];
  splits: ReadonlyArray<{ memberId: string; amountCents: number }>;
  purchase: Purchase;
}

export interface ExportSettlementRow {
  date: string;
  description: string;
  amountCents: number;
  category: string;
  paidBy: string;
  notes: string | null;
}

export interface ExportLayout {
  /** Miembro para el que se calcula `mi_parte`. */
  viewerMemberId: string;
  shares: ReadonlyArray<{ memberId: string; column: string }>;
  includeKind: boolean;
}

export function exportHeader(layout: ExportLayout): string {
  return csvLine([...EXPORT_BASE_COLUMNS, ...layout.shares.map((share) => share.column), ...(layout.includeKind ? [EXPORT_KIND_COLUMN] : []), ...EXPORT_PURCHASE_COLUMNS]);
}

/** Fila de un gasto. `mi_parte` de un gasto sin parte de quien exporta es 0; la columna de quien no participa queda vacía. */
export function exportExpenseLine(row: ExportExpenseRow, layout: ExportLayout): string {
  const parts = new Map(row.splits.map((split) => [split.memberId, split.amountCents]));
  return csvLine([
    row.date,
    row.description,
    centsToCsv(row.amountCents),
    row.category,
    row.paidBy,
    centsToCsv(parts.get(layout.viewerMemberId) ?? 0),
    row.notes ?? "",
    row.tags.join(", "),
    ...layout.shares.map((share) => {
      const cents = parts.get(share.memberId);
      return cents === undefined ? "" : centsToCsv(cents);
    }),
    ...(layout.includeKind ? [EXPORT_KIND_EXPENSE] : []),
    // `PURCHASE_FIELDS` va en el orden de `EXPORT_PURCHASE_COLUMNS`.
    ...PURCHASE_FIELDS.map((field) => row.purchase[field] ?? ""),
  ]);
}

/** Fila de un pago entre miembros: no tiene partes, etiquetas ni datos de compra. */
export function exportSettlementLine(row: ExportSettlementRow, layout: ExportLayout): string {
  return csvLine([row.date, row.description, centsToCsv(row.amountCents), row.category, row.paidBy, "", row.notes ?? "", "", ...layout.shares.map(() => ""), ...(layout.includeKind ? [EXPORT_KIND_SETTLEMENT] : []), ...EXPORT_PURCHASE_COLUMNS.map(() => "")]);
}
