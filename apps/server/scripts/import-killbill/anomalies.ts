// Registro de anomalías del control previo y del plan (apartado 8.5).
import type { Anomaly, AnomalyDetail, Severity } from "./types";

/** Detalles que se guardan por código: el informe es para leerlo, no un volcado. */
const MAX_DETAILS = 500;

export class AnomalyLog {
  private readonly byCode = new Map<string, { severity: Severity; ids: string[]; seen: Set<string>; details: AnomalyDetail[] }>();

  /** Anota `id` bajo `code` (una vez por identificador). La gravedad sale del prefijo salvo que se indique. */
  add(code: string, id: string, detail?: AnomalyDetail, severity?: Severity): void {
    let entry = this.byCode.get(code);
    if (!entry) {
      entry = { severity: severity ?? (code.startsWith("B-") ? "blocker" : "warning"), ids: [], seen: new Set(), details: [] };
      this.byCode.set(code, entry);
    }
    if (entry.seen.has(id)) return;
    entry.seen.add(id);
    entry.ids.push(id);
    if (detail && entry.details.length < MAX_DETAILS) entry.details.push(detail);
  }

  /** Como `add`, para un `id` con varios detalles (varios campos de la misma fila). */
  addAll(code: string, id: string, detail: AnomalyDetail): void {
    const entry = this.byCode.get(code);
    if (!entry?.seen.has(id)) this.add(code, id, detail);
    else if (entry.details.length < MAX_DETAILS) entry.details.push(detail);
  }

  has(code: string): boolean {
    return this.byCode.has(code);
  }

  list(): Anomaly[] {
    return [...this.byCode.entries()]
      .map(([code, entry]) => ({
        code,
        severity: entry.severity,
        count: entry.ids.length,
        ids: entry.ids,
        ...(entry.details.length > 0 ? { details: entry.details } : {}),
      }))
      .sort((a, b) => (a.severity === b.severity ? a.code.localeCompare(b.code) : a.severity === "blocker" ? -1 : 1));
  }
}

export function hasBlockers(anomalies: readonly Anomaly[]): boolean {
  return anomalies.some((item) => item.severity === "blocker");
}
