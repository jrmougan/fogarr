// Lo que una persona cambió en fogarr no lo pisa repetir la importación (07, apartado 8.3).
// Puro: compara, campo a campo, lo que hay en fogarr con la huella de lo que dejó allí la última
// importación. Si es distinto, alguien lo cambió en fogarr y manda fogarr para siempre; si es igual,
// nadie lo ha tocado y manda killbill.
import { createHash } from "node:crypto";
import type { Row } from "./plan";
import type { FieldBaseline, ImportState } from "./types";

export type ProtectedTable = "core_user" | "core_member";

/** Campo → columnas que forman su valor. El estado va con su fecha de baja: son un solo cambio. */
const FIELDS: Readonly<Record<ProtectedTable, Readonly<Record<string, readonly string[]>>>> = {
  core_user: { name: ["name"] },
  core_member: { displayName: ["displayName"], avatar: ["avatar"], role: ["role"], status: ["status", "leftAt"] },
};
/** Columnas que killbill no tiene: si hay algo, solo puede ser de fogarr. No se escriben. */
const FOGARR_ONLY: Readonly<Record<ProtectedTable, readonly string[]>> = { core_user: ["image", "locale"], core_member: ["color", "preferences"] };
const REPORTED_FOGARR_ONLY = new Set(["image", "locale", "color"]);

/** Marcas que sustituyen a la huella cuando el campo ya es de fogarr. */
const OWN = "fogarr";
/** Igual, pero no se pudo saber si alguien lo cambió: lo importó una versión que no guardaba huellas. */
const UNSURE = "fogarr?";

/** Margen entre el reloj del servidor y el de la importación al comparar `updatedAt`. */
const CLOCK_MARGIN_MS = 60 * 60 * 1000;

export interface KeptField {
  table: ProtectedTable;
  id: string;
  householdId: string | null;
  field: string;
  /** ¿Consta que se cambió en fogarr? `false`: no se puede saber y se conserva por prudencia. */
  known: boolean;
  /** Solo de papel y estado, que no son datos personales. */
  fogarr?: string;
  killbill?: string;
}

function text(value: unknown): string {
  if (value === null || value === undefined) return "∅";
  return value instanceof Date ? value.toISOString() : String(value);
}

/** Huella corta: basta para comparar y no deja otra copia del nombre en los ajustes. */
function fingerprint(id: string, columns: readonly string[], row: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify([id, ...columns.map((column) => text(row[column]))])).digest("hex").slice(0, 24);
}

/**
 * Lo importado con una versión sin huellas: ¿seguro que nadie ha escrito la fila en fogarr desde
 * entonces? Aquella versión devolvía `updatedAt` a la fecha de killbill y toda escritura de fogarr lo
 * mueve. Tras una importación parcial (`--only-households`) la fecha no vale para todas las filas.
 */
function untouchedSince(previous: ImportState | null, table: ProtectedTable, current: Record<string, unknown>): boolean {
  if (!previous || !(current["updatedAt"] instanceof Date)) return false;
  if ((previous.counts[table] ?? 0) < (previous.ids[table]?.length ?? Number.POSITIVE_INFINITY)) return false;
  return current["updatedAt"].getTime() + CLOCK_MARGIN_MS < Date.parse(previous.importedAt);
}

export interface Merged {
  row: Row;
  baseline: FieldBaseline;
  kept: KeptField[];
}

/** La fila que se escribe: la planificada, con lo que es de fogarr tal como está allí. */
export function mergeRow(table: ProtectedTable, planned: Row, current: Record<string, unknown> | undefined, previous: ImportState | null): Merged {
  const row: Row = { ...planned };
  const baseline: FieldBaseline = {};
  const kept: KeptField[] = [];
  const householdId = table === "core_member" ? String(planned["householdId"]) : null;
  const before = previous?.baseline?.[table]?.[planned.id];
  for (const [field, columns] of Object.entries(FIELDS[table])) {
    const incoming = fingerprint(planned.id, columns, planned);
    baseline[field] = incoming;
    if (!current) continue;
    const actual = fingerprint(planned.id, columns, current);
    const last = before?.[field];
    let mark: string | null = null;
    if (last === OWN || last === UNSURE) mark = last;
    else if (last !== undefined) mark = actual === last ? null : OWN;
    else if (actual !== incoming && !untouchedSince(previous, table, current)) mark = UNSURE;
    if (mark === null) continue;
    baseline[field] = mark;
    for (const column of columns) row[column] = current[column];
    if (actual === incoming) continue;
    const values = field === "role" || field === "status" ? { fogarr: text(current[field]), killbill: text(planned[field]) } : {};
    kept.push({ table, id: planned.id, householdId, field, known: mark === OWN, ...values });
  }
  if (current) {
    for (const column of FOGARR_ONLY[table]) {
      delete row[column];
      if (REPORTED_FOGARR_ONLY.has(column) && current[column] !== null) kept.push({ table, id: planned.id, householdId, field: column, known: true });
    }
    // La última escritura, de quien sea: conservar algo no cuenta como cambio.
    const [mine, theirs] = [current["updatedAt"], planned["updatedAt"]];
    if (mine instanceof Date && theirs instanceof Date && mine > theirs) row["updatedAt"] = mine;
  }
  return { row, baseline, kept };
}

const isActiveOwner = (row: Record<string, unknown>) => row["status"] === "ACTIVE" && row["role"] === "OWNER";

/**
 * Un hogar no se queda sin `OWNER` (RF-NUC-35) por juntar las bajas de fogarr con las de killbill: si
 * no queda ninguno, quienes lo eran en fogarr siguen siéndolo. Lo retenido no pasa a ser «de fogarr»:
 * cuando el hogar tenga otro propietario, llegará lo de killbill. Si en fogarr ya no lo era nadie (el
 * hogar se había vaciado), vale el papel de killbill de quien esté activo. A quien está de baja en
 * fogarr no se le devuelve el acceso ni para esto: el hogar se queda vacío.
 * Cambia `merged` y devuelve los ids. `emptyInSource`: hogares sin nadie activo en killbill, que se
 * siguen si tampoco queda nadie en fogarr.
 */
export function keepOwners(merged: Map<string, Merged>, existing: readonly Record<string, unknown>[], planned: readonly Row[], emptyInSource: ReadonlySet<string>): string[] {
  const before = new Map(existing.map((row) => [String(row["id"]), row]));
  const incoming = new Map(planned.map((row) => [row.id, row]));
  const after = new Map<string, Record<string, unknown>[]>();
  for (const row of [...existing.filter((item) => !merged.has(String(item["id"]))), ...[...merged.values()].map((item) => item.row)]) {
    const householdId = String(row["householdId"]);
    after.set(householdId, [...(after.get(householdId) ?? []), row]);
  }
  const owners: string[] = [];
  /** Escribe en la fila los campos tal como están en `source`; una marca «de fogarr» se respeta. */
  const take = (id: string, source: Record<string, unknown>, fields: readonly string[]) => {
    const item = merged.get(id) as Merged;
    for (const field of fields) {
      const columns = FIELDS.core_member[field] as readonly string[];
      for (const column of columns) item.row[column] = source[column];
      if (item.baseline[field] !== OWN && item.baseline[field] !== UNSURE) item.baseline[field] = fingerprint(id, columns, source);
    }
    owners.push(id);
  };
  for (const [householdId, members] of after) {
    if (members.some(isActiveOwner)) continue;
    const nobody = !members.some((row) => row["status"] === "ACTIVE");
    if (nobody && emptyInSource.has(householdId)) continue;
    const ids = members.map((row) => String(row["id"])).filter((id) => merged.has(id));
    const previous = ids.filter((id) => isActiveOwner(before.get(id) ?? {}));
    for (const id of previous) {
      const current = before.get(id) as Record<string, unknown>;
      take(id, current, ["role", "status"]);
      (merged.get(id) as Merged).row["updatedAt"] = current["updatedAt"];
    }
    if (previous.length > 0) continue;
    for (const id of ids) if (merged.get(id)?.row["status"] === "ACTIVE" && incoming.get(id)?.["role"] === "OWNER") take(id, incoming.get(id) as Row, ["role"]);
  }
  return owners.sort();
}
