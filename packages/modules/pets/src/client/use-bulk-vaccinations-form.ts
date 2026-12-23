import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { MAX_BULK_VACCINATIONS, type BulkVaccinationsInput } from "../domain/types";
import { presentValues, textOrNull } from "./form-values";

// Volcar una cartilla en papel (RF-MAS-24), sin interfaz. O se guardan todas las filas o ninguna.

export interface VaccinationRow {
  /** Solo para la pantalla. */
  key: number;
  administeredOn: string;
  name: string;
  productName: string;
  batchNumber: string;
}
export type RowProblem = "administeredOn" | "name";

const FIRST_ROWS = 3;
const emptyRow = (key: number): VaccinationRow => ({ key, administeredOn: "", name: "", productName: "", batchNumber: "" });
const isBlank = (row: VaccinationRow) => [row.administeredOn, row.name, row.productName, row.batchNumber].every((value) => value.trim() === "");

/** Una fila en blanco no cuenta; una a medias, sí. */
export function rowProblem(row: VaccinationRow, today: PlainDate): RowProblem | null {
  if (isBlank(row)) return null;
  if (!isPlainDate(row.administeredOn) || row.administeredOn < "1900-01-01" || row.administeredOn > today) return "administeredOn";
  return row.name.trim() === "" ? "name" : null;
}

export const bulkVaccinationsInput = (rows: readonly VaccinationRow[], petId: string): BulkVaccinationsInput => ({
  petId,
  items: rows.filter((row) => !isBlank(row)).map((row) => ({ administeredOn: row.administeredOn, name: row.name.trim(), ...presentValues({ productName: textOrNull(row.productName), batchNumber: textOrNull(row.batchNumber) }) })),
});

export function useBulkVaccinationsForm(today: PlainDate) {
  const [rows, setRows] = useState<readonly VaccinationRow[]>(() => Array.from({ length: FIRST_ROWS }, (_, index) => emptyRow(index)));
  const problems = new Map(rows.flatMap((row) => {
    const problem = rowProblem(row, today);
    return problem ? [[row.key, problem] as const] : [];
  }));
  return {
    rows,
    problems,
    /** Cuántas se guardarían. */
    count: rows.filter((row) => !isBlank(row)).length,
    canAdd: rows.length < MAX_BULK_VACCINATIONS,
    add: () => setRows((current) => (current.length < MAX_BULK_VACCINATIONS ? [...current, emptyRow(Math.max(-1, ...current.map((row) => row.key)) + 1)] : current)),
    remove: (key: number) => setRows((current) => current.filter((row) => row.key !== key)),
    set: (key: number, patch: Partial<Omit<VaccinationRow, "key">>) => setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row))),
  };
}
