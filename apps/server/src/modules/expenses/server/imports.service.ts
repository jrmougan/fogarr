import { createHash } from "node:crypto";
import { RateLimitedError } from "@fogarr/core/kernel";
import { isPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { IMPORT_DESCRIPTION_MAX, IMPORT_MAX_ROWS, importFingerprintSources } from "@fogarr/module-expenses/domain/bank-csv";
import { DEFAULT_CATEGORY_KEY, searchText } from "@fogarr/module-expenses/domain/categories";
import { latestExpenseDate } from "@fogarr/module-expenses/domain/policy";
import { computeSplit, defaultSplit, MAX_AMOUNT_CENTS } from "@fogarr/module-expenses/domain/splits";
import type { ImportCreateInput, ImportResult } from "@fogarr/module-expenses/domain/types";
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
}

/** `data` solo lleva la posición de la fila y el motivo: nunca su contenido. */
const rowInvalid = (row: number, reason: RowIssue) => new ExpenseInputError("IMPORT_ROW_INVALID", "Una fila no es válida", { row, reason });

function validRows(ctx: HouseholdContext, input: ImportCreateInput): ValidRow[] {
  if (input.rows.length === 0) throw new ExpenseInputError("IMPORT_EMPTY", "No hay ninguna fila que importar");
  if (input.rows.length > IMPORT_MAX_ROWS) throw new ExpenseInputError("IMPORT_TOO_MANY_ROWS", "Una importación admite como mucho 2000 filas", { max: IMPORT_MAX_ROWS });
  // Como en el alta de un gasto: fecha civil real y, como mucho, un día por delante de hoy.
  const latest = latestExpenseDate(todayIn(ctx.household.timezone, ctx.now));
  return input.rows.map((row, index) => {
    if (!isPlainDate(row.date) || row.date > latest) throw rowInvalid(index, "INVALID_DATE");
    if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || row.amountCents > MAX_AMOUNT_CENTS) throw rowInvalid(index, "INVALID_AMOUNT");
    const description = row.description.replace(/\s+/g, " ").trim();
    if (description.length < 1 || Array.from(description).length > IMPORT_DESCRIPTION_MAX) throw rowInvalid(index, "INVALID_DESCRIPTION");
    return { date: row.date, amountCents: row.amountCents, description, fingerprintDescription: row.description.trim(), categoryId: row.categoryId };
  });
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** De las huellas dadas, las que ya están en el hogar: en un gasto o en una lápida (CA2). */
async function knownFingerprints(tx: TenantDb, fingerprints: readonly string[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (let start = 0; start < fingerprints.length; start += CHUNK) {
    const chunk = fingerprints.slice(start, start + CHUNK);
    const [expenses, tombstones] = await Promise.all([
      tx.selectFrom("expenses_expense").select("importFingerprint").where("importFingerprint", "in", chunk).execute(),
      tx.selectFrom("expenses_import_tombstone").select("importFingerprint").where("importFingerprint", "in", chunk).execute(),
    ]);
    for (const row of [...expenses, ...tombstones]) if (row.importFingerprint) known.add(row.importFingerprint);
  }
  return known;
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

    // En el hogar personal la huella es del usuario (compatible con killbill); en el resto, del hogar.
    const scope = ctx.household.type === "PERSONAL" ? (ctx.member.userId ?? ctx.householdId) : ctx.householdId;
    const fingerprints = importFingerprintSources(scope, rows.map((row) => ({ ...row, description: row.fingerprintDescription }))).map(sha256);
    const known = await knownFingerprints(tx, fingerprints);

    const fresh = rows.flatMap((row, index) => {
      const importFingerprint = fingerprints[index] as string;
      if (known.has(importFingerprint)) return [];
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

    const result = { created: created.length, skipped: rows.length - created.length };
    // Una sola entrada de actividad por importación, y solo si creó algo: cifras, nunca conceptos.
    if (result.created > 0) await emit(ctx, "expenses.import.completed", result, { tx, summaryKey: "expenses.activity.import.completed", summaryParams: { count: result.created } });
    return result;
  });
}
