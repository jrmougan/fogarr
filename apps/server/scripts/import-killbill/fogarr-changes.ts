// Lo que una persona cambió en fogarr no lo pisa repetir la importación (07, apartado 8.3).
// Puro: compara, campo a campo, lo que hay en fogarr con la huella de lo que dejó allí la última
// importación. Si es distinto, alguien lo cambió en fogarr y manda fogarr para siempre; si es igual,
// nadie lo ha tocado y manda killbill.
import { createHash } from "node:crypto";
import type { Row } from "./plan";
import type { FieldBaseline, ImportState } from "./types";

export const PROTECTED_TABLES = ["core_user", "core_household", "core_member", "expenses_category", "expenses_tag", "expenses_recurring_series", "lists_list", "lists_item"] as const;
export type ProtectedTable = (typeof PROTECTED_TABLES)[number];
export const isProtected = (table: string): table is ProtectedTable => (PROTECTED_TABLES as readonly string[]).includes(table);

/** Campo → columnas que forman su valor: las que van juntas son un solo cambio (estado y su fecha, cantidad y unidad). */
const FIELDS: Readonly<Record<ProtectedTable, Readonly<Record<string, readonly string[]>>>> = {
  // Cambiar el correo lo deja verificado; lo importado también lo está, así que verificar no es un cambio.
  core_user: { name: ["name"], email: ["email", "emailVerified"] },
  core_household: { name: ["name"], type: ["type"], status: ["status", "archivedAt"], timezone: ["timezone"], locale: ["locale"] },
  core_member: { displayName: ["displayName"], avatar: ["avatar"], role: ["role"], status: ["status", "leftAt"] },
  expenses_category: { name: ["name"], emoji: ["emoji"], icon: ["icon"], hex: ["hex"], sortOrder: ["sortOrder"] },
  expenses_tag: { name: ["name", "nameNormalized"], color: ["color"] },
  // `parts`: las filas de `expenses_recurring_split`, que van con el importe (`seriesParts`). Sin la próxima fecha, que
  // también mueve el trabajo que crea los gastos.
  expenses_recurring_series: {
    description: ["description"],
    notes: ["notes"],
    category: ["categoryId"],
    paidBy: ["paidByMemberId"],
    tags: ["tagIds"],
    split: ["amountCents", "splitStrategy", "allParticipants", "parts"],
    schedule: ["unit", "every", "startDate", "firstDate", "endDate"],
    status: ["status"],
  },
  lists_list: { name: ["name"], description: ["description"], sortOrder: ["sortOrder"] },
  lists_item: { name: ["name"], quantity: ["quantity", "unit"], note: ["note"], aisleKey: ["aisleKey"], check: ["isChecked", "checkedByMemberId", "checkedAt"], sortOrder: ["sortOrder"] },
};
/**
 * Columnas que killbill no tiene: si hay algo, solo puede ser de fogarr. No se escriben en una fila que
 * ya existe, haya huella o no. La VISIBILIDAD de una lista está aquí a propósito (RF-LIS-02): en killbill
 * no hay listas privadas, así que ninguna importación puede volver a enseñar una, ni ocultar la que
 * alguien compartió de nuevo.
 */
const FOGARR_ONLY: Readonly<Record<ProtectedTable, readonly string[]>> = {
  core_user: ["image", "locale"],
  core_household: ["icon"],
  core_member: ["color", "preferences"],
  expenses_category: ["archivedAt"],
  expenses_tag: [],
  expenses_recurring_series: [],
  lists_list: ["visibility", "ownerMemberId", "archivedAt", "icon", "color", "dueDate", "revision", "createdByMemberId"],
  lists_item: ["assignedToMemberId", "dueDate", "url", "estimatedPriceCents", "createdByMemberId", "listId"],
};
const UNREPORTED = new Set(["preferences", "ownerMemberId", "revision", "createdByMemberId", "listId"]);
/** Campos que fogarr escribe sin mover `updatedAt` (`reorderLists`): sin huella, nunca se sabe. */
const SILENT = new Set(["lists_list.sortOrder"]);

/** Columnas que se conservan con un campo sin contar como un cambio suyo. */
const CARRIED: Readonly<Record<string, readonly string[]>> = { "expenses_recurring_series.schedule": ["anchorDay", "nextRunDate"] };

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
  /** Solo de los artículos: su lista, por la que los agrupa el informe. */
  listId?: string;
  field: string;
  /** ¿Consta que se cambió en fogarr? `false`: no se puede saber y se conserva por prudencia. */
  known: boolean;
  /** Solo de papel y estado, que no son datos personales. */
  fogarr?: string;
  killbill?: string;
}

function text(value: unknown): string {
  if (value === null || value === undefined) return "∅";
  if (Array.isArray(value)) return [...value].sort().join(",");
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
  // De listas y categorías faltan filas en cuanto alguien las borra en killbill: la parcial se ve en los hogares.
  const whole = table === "core_user" || table === "core_member" ? table : "core_household";
  if ((previous.counts[whole] ?? 0) < (previous.ids[whole]?.length ?? Number.POSITIVE_INFINITY)) return false;
  return current["updatedAt"].getTime() + CLOCK_MARGIN_MS < Date.parse(previous.importedAt);
}

export interface Merged {
  row: Row;
  baseline: FieldBaseline;
  kept: KeptField[];
}

/** ¿Es ya de fogarr ese campo? */
export const isOwn = (merged: Merged, field: string): boolean => merged.baseline[field] === OWN || merged.baseline[field] === UNSURE;

/** ¿Se cambió ese campo en fogarr desde la última importación? Sin huella no se sabe: que sí. */
export function changedInFogarr(table: ProtectedTable, field: string, current: Record<string, unknown>, previous: ImportState | null): boolean {
  const id = String(current["id"]);
  const last = previous?.baseline?.[table]?.[id]?.[field];
  return last === undefined || last === OWN || last === UNSURE || last !== fingerprint(id, FIELDS[table][field] ?? [], current);
}

/** ¿De quién es el campo? `null`: de killbill. `incoming`: la huella de lo que trae. */
function ownerMark(table: ProtectedTable, field: string, incoming: string, current: Record<string, unknown>, previous: ImportState | null): string | null {
  const id = String(current["id"]);
  const actual = fingerprint(id, FIELDS[table][field] ?? [], current);
  const last = previous?.baseline?.[table]?.[id]?.[field];
  if (last === OWN || last === UNSURE) return last;
  if (last !== undefined) return actual === last ? null : OWN;
  // En fogarr un correo se cambia, pero no se quita: sin ninguno, nadie lo ha tocado y hace falta para entrar.
  if (table === "core_user" && field === "email" && (current["email"] ?? null) === null) return null;
  return actual !== incoming && (SILENT.has(`${table}.${field}`) || !untouchedSince(previous, table, current)) ? UNSURE : null;
}

/** ¿Conserva esa cuenta el correo que tiene en fogarr? `planned`: lo que trae killbill. */
export function keepsEmail(planned: { email: string; emailVerified: boolean }, current: Record<string, unknown>, previous: ImportState | null): boolean {
  return ownerMark("core_user", "email", fingerprint(String(current["id"]), FIELDS.core_user["email"] ?? [], planned), current, previous) !== null;
}

/** La fila que se escribe: la planificada, con lo que es de fogarr tal como está allí. */
export function mergeRow(table: ProtectedTable, planned: Row, current: Record<string, unknown> | undefined, previous: ImportState | null): Merged {
  const row: Row = { ...planned };
  const baseline: FieldBaseline = {};
  const kept: KeptField[] = [];
  const householdId = table === "core_user" ? null : table === "core_household" ? planned.id : String(planned["householdId"]);
  const where = { table, id: planned.id, householdId, ...(table === "lists_item" ? { listId: String(planned["listId"]) } : {}) };
  for (const [field, columns] of Object.entries(FIELDS[table])) {
    const incoming = fingerprint(planned.id, columns, planned);
    baseline[field] = incoming;
    if (!current) continue;
    const actual = fingerprint(planned.id, columns, current);
    const mark = ownerMark(table, field, incoming, current, previous);
    if (mark === null) continue;
    baseline[field] = mark;
    for (const column of [...columns, ...(CARRIED[`${table}.${field}`] ?? [])]) row[column] = current[column];
    if (actual === incoming) continue;
    const values = field === "role" || field === "status" ? { fogarr: text(current[field]), killbill: text(planned[field]) } : {};
    kept.push({ ...where, field, known: mark === OWN, ...values });
  }
  if (current) {
    for (const column of FOGARR_ONLY[table]) {
      delete row[column];
      if (!UNREPORTED.has(column) && text(current[column]) !== text(planned[column])) kept.push({ ...where, field: column, known: true });
    }
    // La última escritura, de quien sea: conservar algo no cuenta como cambio.
    const [mine, theirs] = [current["updatedAt"], planned["updatedAt"]];
    if (mine instanceof Date && theirs instanceof Date && mine > theirs) row["updatedAt"] = mine;
  }
  return { row, baseline, kept };
}

/**
 * Filas que se importaron y ya no están: alguien las borró en fogarr, y no vuelven. Basta con los
 * identificadores, que guardan todas las versiones. Con una lista se van sus artículos, también los que
 * se añadieron después en killbill. Una categoría que aún use algo de lo importado sí vuelve: los gastos
 * los manda killbill y no pueden quedarse sin ella. Una etiqueta no: sus gastos llegan sin ella.
 */
export function deletedInFogarr(table: ProtectedTable, planned: readonly Row[], existing: ReadonlySet<string>, previous: ImportState | null, context: { lists?: ReadonlySet<string>; used?: ReadonlySet<string> } = {}): { deleted: Row[]; returned: string[] } {
  if (table !== "lists_list" && table !== "lists_item" && table !== "expenses_category" && table !== "expenses_tag") return { deleted: [], returned: [] };
  const imported = new Set([...(previous?.ids[table] ?? []), ...Object.keys(previous?.baseline?.[table] ?? {})]);
  const gone = planned.filter((row) => !existing.has(row.id) && (imported.has(row.id) || context.lists?.has(String(row["listId"]))));
  const returned = gone.filter((row) => context.used?.has(row.id)).map((row) => row.id);
  return { deleted: gone.filter((row) => !returned.includes(row.id)), returned };
}

/** Categorías que usa algo de lo que se importa. */
export const usedCategories = (tables: { expenses_expense: Row[]; expenses_recurring_series: Row[]; expenses_budget: Row[] }): Set<string> =>
  new Set([...tables.expenses_expense, ...tables.expenses_recurring_series, ...tables.expenses_budget].map((row) => String(row["categoryId"])));

/**
 * El nombre de una etiqueta es único en su hogar, y juntar los de fogarr con los de killbill puede repetirlo.
 * Una nueva que se llame como otra que ya está no se crea: sus gastos llevan la que hay (como al fusionar
 * etiquetas, 4.12). Una que ya está conserva su nombre mientras otra tenga el que le tocaría.
 * Cambia `merged` y devuelve las que no se crean → la que las sustituye. `existing`: todas las de esos hogares.
 */
export function settleTagNames(merged: Map<string, Merged>, existing: readonly Record<string, unknown>[]): Map<string, string> {
  const nameOf = (row: Record<string, unknown>) => `${String(row["householdId"])}|${String(row["nameNormalized"])}`;
  const inUse = new Map(existing.map((row) => [nameOf(row), String(row["id"])]));
  const final = new Map<string, string>();
  const present = new Set<string>();
  for (const current of existing) {
    const id = String(current["id"]);
    present.add(id);
    const item = merged.get(id);
    if (item && nameOf(item.row) !== nameOf(current)) {
      if (inUse.has(nameOf(item.row))) {
        for (const column of FIELDS.expenses_tag["name"] as readonly string[]) item.row[column] = current[column];
        item.baseline["name"] = fingerprint(id, FIELDS.expenses_tag["name"] as readonly string[], current);
        item.kept.push({ table: "expenses_tag", id, householdId: String(current["householdId"]), field: "name", known: true });
      } else {
        inUse.set(nameOf(item.row), id);
      }
    }
    final.set(nameOf(item?.row ?? current), id);
  }
  const replaced = new Map<string, string>();
  for (const [id, item] of merged) {
    if (present.has(id)) continue;
    const holder = final.get(nameOf(item.row));
    if (holder === undefined) final.set(nameOf(item.row), id);
    else {
      replaced.set(id, holder);
      merged.delete(id);
    }
  }
  return replaced;
}

const isActiveOwner = (row: Record<string, unknown>) => row["status"] === "ACTIVE" && row["role"] === "OWNER";

/**
 * Un hogar no se queda sin `OWNER` (RF-NUC-35) por juntar las bajas de fogarr con las de killbill: si
 * no queda ninguno, quienes lo eran en fogarr siguen siéndolo. Lo retenido no pasa a ser «de fogarr»:
 * cuando el hogar tenga otro propietario, llegará lo de killbill. Si en fogarr ya no lo era nadie (el
 * hogar se había vaciado), vale el papel de killbill de quien esté activo; y si allí el propietario es
 * alguien que borró su cuenta en fogarr, lo es quien lleve más tiempo en el hogar (4.3), con cuenta y mejor si puede entrar y no tiene
 * el acceso limitado (`cannotEnter`: cuentas desactivadas o de invitado). A quien está de baja en
 * fogarr no se le devuelve el acceso ni para esto: el hogar se queda vacío.
 * Cambia `merged` y devuelve los ids. `emptyInSource`: hogares sin nadie activo en killbill, que se
 * siguen si tampoco queda nadie en fogarr.
 */
export function keepOwners(merged: Map<string, Merged>, existing: readonly Record<string, unknown>[], planned: readonly Row[], emptyInSource: ReadonlySet<string>, cannotEnter: ReadonlySet<string> = new Set()): string[] {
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
    if (owners.some((id) => ids.includes(id))) continue;
    const [oldest] = members
      .filter((row) => row["status"] === "ACTIVE" && row["userId"] !== null && merged.has(String(row["id"])))
      .sort((a, b) => Number(cannotEnter.has(String(a["userId"]))) - Number(cannotEnter.has(String(b["userId"]))) || Number(a["role"] === "LIMITED") - Number(b["role"] === "LIMITED") || (a["joinedAt"] as Date).getTime() - (b["joinedAt"] as Date).getTime() || (String(a["id"]) < String(b["id"]) ? -1 : 1));
    if (oldest) take(String(oldest["id"]), { ...oldest, role: "OWNER" }, ["role"]);
  }
  return owners.sort();
}
