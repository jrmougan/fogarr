import { createHash } from "node:crypto";
import { RateLimitedError } from "@fogarr/core/kernel";
import { isPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { IMPORT_DESCRIPTION_MAX, IMPORT_MAX_ROWS, importFingerprintSources } from "@fogarr/module-expenses/domain/bank-csv";
import { DEFAULT_CATEGORY_KEY, searchText } from "@fogarr/module-expenses/domain/categories";
import { latestExpenseDate } from "@fogarr/module-expenses/domain/policy";
import { computeSplit, defaultSplit, MAX_AMOUNT_CENTS } from "@fogarr/module-expenses/domain/splits";
import type { ImportCreateInput, ImportPreviewInput, ImportPreviewResult, ImportResult, ImportRowStatus } from "@fogarr/module-expenses/domain/types";
import type { TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { consumeRateLimit } from "@/core/rate-limit";
import { loadEffectiveCategories } from "./categories.service";
import { ExpenseInputError, fromDomain, requireActiveHousehold } from "./errors";
import { publishNewExpenseLedgers } from "./ledger";
import { loadMembers, loadProfiles } from "./members";
import { readSettings } from "./settings.service";

// Importación de CSV bancario (docs/spec/02-gastos.md, RF-GAS-53). El fichero se analiza en el
// cliente; aquí llegan filas ya normalizadas, que son igualmente ENTRADA NO FIABLE: se validan
// todas antes de escribir nada (todo o nada) y nada de su contenido va a los registros ni a
// la actividad (solo cuántos gastos se crearon).

/** Importaciones por usuario: 20 cada 10 minutos (contador persistente del núcleo). */
const IMPORT_LIMIT = { limit: 20, windowMs: 10 * 60_000 };
/** Vistas previas por usuario: 60 cada 10 minutos (cada cambio del mapeo pide una). */
const PREVIEW_LIMIT = { limit: 60, windowMs: 10 * 60_000 };
/** Filas por sentencia: muy por debajo del tope de parámetros de PostgreSQL. */
const CHUNK = 500;

type RowIssue = "INVALID_DATE" | "INVALID_AMOUNT" | "INVALID_DESCRIPTION";

interface ValidRow {
  date: string;
  amountCents: number;
  /** Concepto que se guarda: espacios internos colapsados. */
  description: string;
  /**
   * Concepto con el que se calcula la huella: el recibido, solo recortado, como en killbill
   * (`description.trim().toLowerCase()` sin colapsar espacios), para que reimportar un extracto
   * ya importado allí no duplique (RF-GAS-53 CA4).
   */
  fingerprintDescription: string;
  categoryId: string | undefined;
  /** La fila pide volver a crear un gasto importado y borrado antes (lápida `DELETED`). */
  includeDeleted: boolean;
}

/** `data` solo lleva la posición de la fila y el motivo: nunca su contenido. */
const rowInvalid = (row: number, reason: RowIssue) => new ExpenseInputError("IMPORT_ROW_INVALID", "Una fila no es válida", { row, reason });

const collapse = (description: string) => description.replace(/\s+/g, " ").trim();
/** Como en el alta de un gasto: fecha civil real y, como mucho, un día por delante de hoy. */
const latestDate = (ctx: HouseholdContext) => latestExpenseDate(todayIn(ctx.household.timezone, ctx.now));

/** Motivo por el que el servidor rechazaría una fila, o `null` si es válida (CA1, CA8). */
function rowIssue(row: { date: string; amountCents: number; description: string }, latest: string): RowIssue | null {
  if (!isPlainDate(row.date) || row.date > latest) return "INVALID_DATE";
  if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || row.amountCents > MAX_AMOUNT_CENTS) return "INVALID_AMOUNT";
  const description = collapse(row.description);
  if (description.length < 1 || Array.from(description).length > IMPORT_DESCRIPTION_MAX) return "INVALID_DESCRIPTION";
  return null;
}

function validRows(ctx: HouseholdContext, input: ImportCreateInput): ValidRow[] {
  if (input.rows.length === 0) throw new ExpenseInputError("IMPORT_EMPTY", "No hay ninguna fila que importar");
  if (input.rows.length > IMPORT_MAX_ROWS) throw new ExpenseInputError("IMPORT_TOO_MANY_ROWS", "Una importación admite como mucho 2000 filas", { max: IMPORT_MAX_ROWS });
  const latest = latestDate(ctx);
  return input.rows.map((row, index) => {
    const issue = rowIssue(row, latest);
    if (issue) throw rowInvalid(index, issue);
    return {
      date: row.date,
      amountCents: row.amountCents,
      description: collapse(row.description),
      fingerprintDescription: row.description.trim(),
      categoryId: row.categoryId,
      includeDeleted: row.includeDeleted === true,
    };
  });
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * De las huellas dadas, las que ya están en el hogar (CA2): `IMPORTED` si un gasto la lleva o
 * si hay una lápida `MOVED` (el gasto se pasó a otro hogar); `DELETED` si solo hay una lápida
 * `DELETED` (se importó aquí y se borró). Un gasto vivo manda sobre cualquier lápida.
 */
async function knownFingerprints(tx: TenantDb, fingerprints: readonly string[]): Promise<Map<string, "IMPORTED" | "DELETED">> {
  const known = new Map<string, "IMPORTED" | "DELETED">();
  for (let start = 0; start < fingerprints.length; start += CHUNK) {
    const chunk = fingerprints.slice(start, start + CHUNK);
    const [expenses, tombstones] = await Promise.all([
      tx.selectFrom("expenses_expense").select("importFingerprint").where("importFingerprint", "in", chunk).execute(),
      tx.selectFrom("expenses_import_tombstone").select(["importFingerprint", "reason"]).where("importFingerprint", "in", chunk).execute(),
    ]);
    for (const row of tombstones) known.set(row.importFingerprint, row.reason === "DELETED" ? "DELETED" : "IMPORTED");
    for (const row of expenses) if (row.importFingerprint) known.set(row.importFingerprint, "IMPORTED");
  }
  return known;
}

/** Ámbito de la huella: en el hogar personal, el usuario (compatible con killbill); en el resto, el hogar. */
const fingerprintScope = (ctx: HouseholdContext) => (ctx.household.type === "PERSONAL" ? (ctx.member.userId ?? ctx.householdId) : ctx.householdId);

/** Huella de cada fila, en orden: el concepto tal como llega, solo recortado (CA4), y `|n` para las repetidas (CA3). */
function fingerprintsOf(ctx: HouseholdContext, rows: ReadonlyArray<{ date: string; amountCents: number; description: string }>): string[] {
  const sources = importFingerprintSources(
    fingerprintScope(ctx),
    rows.map((row) => ({ date: row.date, amountCents: row.amountCents, description: row.description.trim() })),
  );
  return sources.map(sha256);
}

/**
 * Vista previa de una importación (`contract.expenses.imports.preview`, RF-GAS-53 CA2): el
 * estado de cada fila con las MISMAS huellas que calcularía `importExpenses` si recibiera esas
 * mismas filas. No escribe nada. Una fila que la importación rechazaría sale `INVALID` en vez
 * de abortar la vista previa. Nada del contenido llega a los registros.
 */
export async function previewImport(ctx: HouseholdContext, input: ImportPreviewInput): Promise<ImportPreviewResult> {
  requirePermission(ctx, "expenses.import.run");
  requireActiveHousehold(ctx);
  const who = ctx.actor.userId ?? `member:${ctx.member.id}`;
  const verdict = await consumeRateLimit(`expenses-import-preview:user:${who}`, PREVIEW_LIMIT, ctx.now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiadas vistas previas seguidas", { retryAfterSeconds: verdict.retryAfterSeconds, scope: "user" });

  const latest = latestDate(ctx);
  const fingerprints = fingerprintsOf(ctx, input.rows);
  const known = await knownFingerprints(ctx.db, fingerprints);
  return {
    rows: input.rows.map((row, index): { status: ImportRowStatus } => {
      if (rowIssue(row, latest)) return { status: "INVALID" };
      return { status: known.get(fingerprints[index] as string) ?? "NEW" };
    }),
  };
}

/**
 * Importa filas de un extracto como gastos del hogar (`contract.expenses.imports.create`).
 *  - Validación todo o nada (CA1): hasta 2000 filas, fecha civil real, importe entero mayor
 *    que cero, concepto de 1 a 200 caracteres, categoría del conjunto efectivo.
 *  - Paga quien importa y se aplica el reparto predeterminado del hogar (CA5, RF-GAS-20); en
 *    el hogar personal eso es una sola parte por el total, sin asiento.
 *  - Cada fila lleva su huella; las que ya existen en el hogar se saltan (CA2), y dos filas
 *    idénticas del mismo lote se importan las dos (CA3).
 * Gastos, partes, asientos y evento van en UNA transacción. La actividad anota una sola
 * entrada, con cuántos gastos se crearon.
 */
export async function importExpenses(ctx: HouseholdContext, input: ImportCreateInput): Promise<ImportResult> {
  requirePermission(ctx, "expenses.import.run");
  requireActiveHousehold(ctx);
  const rows = validRows(ctx, input);

  const who = ctx.actor.userId ?? `member:${ctx.member.id}`;
  const verdict = await consumeRateLimit(`expenses-import:user:${who}`, IMPORT_LIMIT, ctx.now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiadas importaciones seguidas", { retryAfterSeconds: verdict.retryAfterSeconds, scope: "user" });

  return ctx.db.transaction(async (tx) => {
    const categories = await loadEffectiveCategories(tx);
    const visible = new Set(categories.map((category) => category.id));
    const fallback = input.defaultCategoryId ?? categories.find((category) => category.key === DEFAULT_CATEGORY_KEY)?.id;
    if (fallback === undefined || !visible.has(fallback) || rows.some((row) => row.categoryId !== undefined && !visible.has(row.categoryId))) {
      throw new ExpenseInputError("INVALID_CATEGORY", "La categoría no existe en este hogar");
    }

    const members = await loadMembers(tx);
    const active = members.filter((member) => member.active).map((member) => member.id);
    const settings = await readSettings(ctx, tx);
    const profiles = await loadProfiles(tx, members);
    // Reparto predeterminado del hogar; sin nadie en él, 422 `SPLIT_REQUIRED` (como el alta).
    const split = fromDomain(() => defaultSplit(settings.defaultSplitStrategy, profiles));
    const paidByMemberId = ctx.member.id;

    const fingerprints = fingerprintsOf(ctx, rows.map((row) => ({ ...row, description: row.fingerprintDescription })));
    const known = await knownFingerprints(tx, fingerprints);

    // Un gasto importado y borrado (lápida `DELETED`) solo vuelve si su fila lo pide de forma
    // explícita (`includeDeleted`). La lápida se borra AQUÍ, con bloqueo de fila, y solo vuelve
    // lo que de verdad se borró: dos importaciones simultáneas no lo crean dos veces (y, además,
    // el `ON CONFLICT` de abajo). Al volver, el gasto lleva la misma huella que tenía.
    const wanted = rows.flatMap((row, index) => {
      const importFingerprint = fingerprints[index] as string;
      return row.includeDeleted && known.get(importFingerprint) === "DELETED" ? [importFingerprint] : [];
    });
    const lifted = new Set<string>();
    for (let start = 0; start < wanted.length; start += CHUNK) {
      const deleted = await tx
        .deleteFrom("expenses_import_tombstone")
        .where("reason", "=", "DELETED")
        .where("importFingerprint", "in", wanted.slice(start, start + CHUNK))
        .returning("importFingerprint")
        .execute();
      for (const row of deleted) lifted.add(row.importFingerprint);
    }

    const fresh = rows.flatMap((row, index) => {
      const importFingerprint = fingerprints[index] as string;
      if (known.has(importFingerprint) && !lifted.has(importFingerprint)) return [];
      const parts = fromDomain(() => computeSplit(row.amountCents, split, active));
      return [{ id: createId(), row, importFingerprint, parts }];
    });

    const created: typeof fresh = [];
    for (let start = 0; start < fresh.length; start += CHUNK) {
      const chunk = fresh.slice(start, start + CHUNK);
      // `ON CONFLICT DO NOTHING`: si otra importación del mismo fichero se adelantó, sus filas
      // se saltan aquí en vez de abortar la transacción entera.
      const inserted = await tx
        .insertInto("expenses_expense")
        .values(
          chunk.map(({ id, row, importFingerprint }) => ({
            id,
            description: row.description,
            descriptionSearch: searchText(row.description),
            amountCents: row.amountCents,
            currency: ctx.household.currency,
            date: row.date,
            categoryId: row.categoryId ?? fallback,
            paidByMemberId,
            createdByMemberId: ctx.member.id,
            splitStrategy: split.strategy,
            importFingerprint,
            createdAt: ctx.now,
            updatedAt: ctx.now,
          })),
        )
        .onConflict((conflict) => conflict.columns(["householdId", "importFingerprint"]).doNothing())
        .returning("id")
        .execute();
      const ids = new Set(inserted.map((item) => item.id));
      created.push(...chunk.filter((item) => ids.has(item.id)));
    }

    for (let start = 0; start < created.length; start += CHUNK) {
      await tx
        .insertInto("expenses_split")
        .values(
          created
            .slice(start, start + CHUNK)
            .flatMap(({ id, parts }) => parts.map((part) => ({ id: createId(), expenseId: id, memberId: part.memberId, amountCents: part.amountCents, inputValue: part.inputValue, createdAt: ctx.now, updatedAt: ctx.now }))),
        )
        .execute();
    }
    await publishNewExpenseLedgers(
      tx,
      created.map(({ id, row, parts }) => ({ id, amountCents: row.amountCents, date: row.date, paidByMemberId, splits: parts })),
      ctx.now,
    );

    const reincluded = created.filter((item) => lifted.has(item.importFingerprint)).length;
    const result = { created: created.length, skipped: rows.length - created.length, reincluded };
    // Una sola entrada de actividad por importación, y solo si creó algo: cifras, nunca conceptos.
    if (result.created > 0) {
      const payload = { created: result.created, skipped: result.skipped };
      await emit(ctx, "expenses.import.completed", payload, { tx, summaryKey: "expenses.activity.import.completed", summaryParams: { count: result.created } });
    }
    return result;
  });
}
