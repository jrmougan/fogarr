// Pruebas unitarias del importador de killbill (docs/spec/07-migracion-desde-killbill.md):
// cada transformación sobre el dataset inventado de `fixtures/dataset.ts`, sin MySQL ni
// PostgreSQL. La prueba de extremo a extremo está en `import-killbill.int.test.ts`.
import { SYSTEM_CATEGORY_KEYS } from "@fogarr/module-expenses/domain/categories";
import itemizedVectors from "@fogarr/module-expenses/domain/__vectors__/itemized.json";
import { balancesFromEntries } from "@fogarr/module-expenses/domain/ledger";
import { lineTotalCents } from "@fogarr/module-expenses/domain/receipt";
import { canonicalMemberOrder } from "@fogarr/module-expenses/domain/splits";
import { receiptSetInputSchema } from "@fogarr/module-expenses/domain/types";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { hasBlockers } from "./anomalies";
import { exclusionsOf } from "./exclusions";
import { killbillEqualShares, ledgerDrift, sourceFormulaBalances } from "./balances";
import { analyzeReceipts, receiptAttachmentId, receiptFileName, sniffImage } from "./files";
import { baseDataset, expense, LAST_MIGRATION, RECEIPT_BROKEN, RECEIPT_JPEG, RECEIPT_PNG, ledgerBalanceRows, line, membership, type RawDataset, type RawRow, split, TEST_NOW, testDataset, user, withKillbillLedger } from "./fixtures/dataset";
import { mergeRow, type KeptField } from "./fogarr-changes";
import { OptionsError, parseImportOptions } from "./options";
import { buildPlan, confirmItemized, KILLBILL_AISLES, type ImportPlan, type PlannedTable, type Row } from "./plan";
import { runPreflight } from "./preflight";
import { receiptJobs, reportedReceiptExpenses, type ReceiptCopyResult, type ReceiptTarget } from "./receipts";
import { consoleSummary, redact, renderReportMarkdown } from "./report";
import { runImport, staleRows } from "./run";
import { KNOWN_KILLBILL_MIGRATIONS, knownVersion, toSnapshot, UnknownSourceVersionError } from "./source";
import type { ImportTarget, VerificationResult } from "./target";
import { EXIT, type ImportSource, type SourceSnapshot, type TargetFacts } from "./types";
import { decimalToScale3, parseCents, parseInstant } from "./values";

// ---------------------------------------------------------------------------------------
// Utilidades

function snapshotOf(data: RawDataset = testDataset()): SourceSnapshot {
  const counts = Object.fromEntries(Object.entries(data).map(([table, rows]) => [table, rows.length]));
  return toSnapshot({ ...data, LedgerBalance: ledgerBalanceRows(data) }, { lastMigration: LAST_MIGRATION, counts, maxUpdatedAt: {} });
}

function facts(overrides: Partial<TargetFacts> = {}): TargetFacts {
  return {
    systemCategories: new Map(SYSTEM_CATEGORY_KEYS.map((key) => [key, `sys_${key}`])),
    existingEmails: new Map(),
    existingAccounts: new Map(),
    existingMembers: new Map(),
    existingLists: new Map(),
    existingUsers: new Set(),
    existingHouseholds: new Set(),
    movedExpenses: new Set(),
    movedOccurrences: new Map(),
    expenseHomes: new Map(),
    occurrences: [],
    existingCategories: new Map(),
    devicesPaired: false,
    closingHouseholds: [],
    previousState: null,
    ...overrides,
  };
}

const MODULES = (type: string) => (type === "PERSONAL" ? ["expenses", "lists"] : ["expenses", "lists"]);

function plan(data: RawDataset = testDataset(), onlyHouseholds: string[] | null = null): ImportPlan {
  return buildPlan(snapshotOf(data), facts(), { timezone: "Europe/Madrid", now: TEST_NOW, onlyHouseholds, modulesFor: MODULES });
}

const rowsOf = (p: ImportPlan, table: PlannedTable) => p.tables[table];
const rowOf = (p: ImportPlan, table: PlannedTable, id: string): Row => {
  const row = p.tables[table].find((item) => item.id === id);
  if (!row) throw new Error(`falta ${table}:${id}`);
  return row;
};
const codes = (items: ReadonlyArray<{ code: string }>) => items.map((item) => item.code);
const anomaly = (p: { anomalies: ReadonlyArray<{ code: string; ids: string[] }> }, code: string) => p.anomalies.find((item) => item.code === code);

/** Copia del dataset con cambios en una tabla. */
function edit(table: string, change: (rows: RawRow[]) => RawRow[], data: RawDataset = baseDataset()): RawDataset {
  return withKillbillLedger({ ...data, [table]: change((data[table] ?? []).map((row) => ({ ...row }))) });
}

// ---------------------------------------------------------------------------------------

/** Estado de una importación anterior completa del dataset. */
function imported(data: RawDataset = testDataset()): TargetFacts["previousState"] {
  return { toolVersion: 1, importedAt: "", source: { lastMigration: LAST_MIGRATION, counts: {}, maxUpdatedAt: {} }, counts: {}, ids: Object.fromEntries(Object.entries(plan(data).tables).map(([table, rows]) => [table, rows.map((row) => row.id)])) };
}
/** Lo que hay en fogarr tras importarlo y borrar `gone` (cuentas y hogares). */
function without(gone: readonly string[], extra: Partial<TargetFacts> = {}): TargetFacts {
  const previousState = imported();
  const left = (table: string) => new Set((previousState?.ids[table] ?? []).filter((id) => !gone.includes(id)));
  return facts({ previousState, existingUsers: left("core_user"), existingHouseholds: left("core_household"), ...extra });
}
function replan(data: RawDataset, target: TargetFacts, onlyHouseholds: string[] | null = null): ImportPlan {
  const snapshot = snapshotOf(data);
  return buildPlan(snapshot, target, { timezone: "Europe/Madrid", now: TEST_NOW, onlyHouseholds, modulesFor: MODULES, exclude: exclusionsOf(snapshot, target) });
}
const ofHousehold = (p: ImportPlan, id: string) => Object.entries(p.tables).flatMap(([table, rows]) => rows.filter((row) => row["householdId"] === id || row.id === id).map((row) => `${table}:${row.id}`));

describe("lo borrado, cerrado o trasladado en fogarr (8.3)", () => {
  it("RF-GAS-59 CA2: sin nada borrado, el plan es el de siempre", () => {
    expect(replan(testDataset(), without([])).tables).toEqual(plan().tables);
  });

  it("RF-GAS-59 CA2 · RF-NUC-17: quien borró su cuenta no vuelve ni recupera sus fichas; sus gastos compartidos siguen y cada parte cuadra", () => {
    const data = edit("Expense", (rows) => [...rows, expense("e_mas", 900, "u_carl", "c_pisokb", "2026-12-05 12:00:00", { splitStrategy: null })]);
    const p = replan(data, without(["u_carl", "p_u_carl"]));
    expect(p.tables.core_user.map((row) => row.id)).not.toContain("u_carl");
    expect(p.tables.core_account.filter((row) => row["userId"] === "u_carl")).toEqual([]);
    expect(ofHousehold(p, "p_u_carl")).toEqual([]);
    expect(p.formerMembers).toEqual(new Set(["mp_carl", "mv_carl"]));
    expect(rowOf(p, "core_member", "mp_carl")).toMatchObject({ userId: null, displayName: "Antiguo miembro", avatar: null, status: "LEFT" });
    // Nadie asciende aquí por su ausencia (lo decide `keepOwners`), y el reparto sin partes es el de killbill, con él.
    expect(rowOf(p, "core_member", "mp_ana")["role"]).toBe("ADMIN");
    const parts = (q: ImportPlan) => q.tables.expenses_split.filter((row) => row["expenseId"] === "e_mas").map((row) => [row["memberId"], row["amountCents"]]);
    expect(parts(p)).toEqual(parts(plan(data)));
    expect(parts(p).length).toBeGreaterThan(1);
    expect(p.tables.core_household.filter((row) => row["createdByUserId"] === "u_carl")).toEqual([]);
    expect(anomaly(p, "A-ACCOUNT-DELETED")?.ids).toEqual(["u_carl"]);
    expect(anomaly(p, "A-HOUSEHOLD-DELETED")?.ids).toEqual(["p_u_carl"]);
    // Nada suyo queda apuntado, salvo el id; y no sale como desaparecido de killbill.
    expect(p.forget["core_account"]).toEqual(new Set(["cred_u_carl"]));
    expect(p.forget["core_user"]).toBeUndefined();
    expect(staleRows(imported()?.ids, p)?.ids.filter((id) => id.includes("carl")) ?? []).toEqual([]);
    // Ni su nombre en ninguna fila.
    expect(JSON.stringify(p.tables)).not.toContain('"Carlos"');
  });

  it("RF-GAS-59 CA2 · RF-NUC-17: si borró la cuenta y se registró de nuevo con el mismo correo, no bloquea la importación", () => {
    const existingEmails = new Map([["carl@example.test", "otra"]]);
    const target = without(["u_carl", "p_u_carl"], { existingEmails });
    const deletedUsers = exclusionsOf(snapshotOf(), target).users;
    expect(codes(runPreflight(snapshotOf(), target))).toContain("B-TARGET-USER");
    expect(codes(runPreflight(snapshotOf(), target, { acceptSourceDrift: false, deletedUsers }))).not.toContain("B-TARGET-USER");
  });

  it("RF-GAS-59 CA2 · RF-NUC-177: el correo de killbill que ya es de otra cuenta de fogarr solo bloquea si habría que escribirlo", () => {
    const row = rowOf(plan(), "core_user", "u_carl");
    const baseline = { core_user: { u_carl: mergeRow("core_user", row, undefined, null).baseline } };
    const later = new Date("2026-12-20T00:00:00.000Z");
    const check = (existingEmails: Array<[string, string]>, email: string | null) => {
      const existingAccounts = email === null ? new Map() : new Map([["u_carl", { id: "u_carl", email, emailVerified: true, updatedAt: later }]]);
      const previousState = { ...(imported() as NonNullable<TargetFacts["previousState"]>), baseline };
      return runPreflight(snapshotOf(), facts({ existingEmails: new Map(existingEmails), existingAccounts, previousState })).find((item) => item.code === "B-TARGET-USER")?.ids;
    };
    // Cambió el suyo en fogarr y otra persona usa ahora el de antes.
    expect(check([["carl@example.test", "otra"], ["carl@fogarr.test", "u_carl"]], "carl@fogarr.test")).toBeUndefined();
    // Aún no está en fogarr, o conserva el que se importó y killbill trae otro ya ocupado.
    expect(check([["carl@example.test", "otra"]], null)).toEqual(["u_carl"]);
    baseline.core_user.u_carl = mergeRow("core_user", { ...row, email: "carl.viejo@example.test" }, undefined, null).baseline;
    expect(check([["carl@example.test", "otra"], ["carl.viejo@example.test", "u_carl"]], "carl.viejo@example.test")).toEqual(["u_carl"]);
    // El correo que se puso en fogarr es el de otra persona de killbill.
    expect(check([["bea@example.test", "u_carl"]], "bea@example.test")).toEqual(["u_bea"]);
  });

  it("RF-GAS-59 CA2 · RF-NUC-28: de un hogar borrado o a la espera de borrarse no se importa nada; solo del borrado se olvida lo apuntado", () => {
    for (const [target, code, forgets] of [
      [without(["c_pareja"]), "A-HOUSEHOLD-DELETED", true],
      [without([], { closingHouseholds: ["c_pareja"] }), "A-HOUSEHOLD-REMOVAL", false],
    ] as const) {
      const p = replan(testDataset(), target);
      expect(ofHousehold(p, "c_pareja")).toEqual([]);
      expect(p.tables.expenses_split.filter((row) => ["e_old", "e_catpers", "e_nocat", "e_strategy"].includes(String(row["expenseId"])))).toEqual([]);
      expect(ofHousehold(p, "c_pisokb")).toEqual(ofHousehold(plan(), "c_pisokb"));
      expect(anomaly(p, code)?.ids).toEqual(["c_pareja"]);
      expect(p.forget["expenses_expense"]?.has("e_old") ?? false).toBe(forgets);
      expect(staleRows(imported()?.ids, p)).toBeNull();
    }
  });

  it("RF-GAS-59 CA2 · RF-NUC-17: un hogar nuevo de killbill en el que solo queda gente que borró su cuenta no se importa; con alguien más, o si ya estaba, sí", () => {
    const only = (members: RawRow[]) => {
      const base = baseDataset();
      return edit("Membership", (rows) => [...rows, ...members], { ...base, Couple: [...(base["Couple"] ?? []), { ...(base["Couple"]?.[1] as RawRow), id: "c_solo", name: "Solo de Carlos", code: "codigo-8" }], Expense: [...(base["Expense"] ?? []), expense("e_solo", 100, "u_carl", "c_solo", "2026-12-05 12:00:00", { splitStrategy: null })] });
    };
    const carl = membership("ms_carl", "c_solo", "u_carl", "OWNER", "2026-12-01 10:00:00");
    const alone = replan(only([carl, membership("ms_ana", "c_solo", "u_ana", "MEMBER", "2026-12-02 10:00:00", { status: "LEFT", leftAt: "2026-12-03 10:00:00.000" })]), without(["u_carl", "p_u_carl"]));
    expect(ofHousehold(alone, "c_solo")).toEqual([]);
    expect(anomaly(alone, "A-HOUSEHOLD-ORPHAN")?.ids).toEqual(["c_solo"]);
    expect(ofHousehold(replan(only([carl, membership("ms_ana", "c_solo", "u_ana", "MEMBER", "2026-12-02 10:00:00")]), without(["u_carl", "p_u_carl"])), "c_solo")).toContain("expenses_expense:e_solo");
    const there = without(["u_carl", "p_u_carl"]);
    there.existingHouseholds.add("c_solo");
    expect(ofHousehold(replan(only([carl]), there), "c_solo")).toContain("expenses_expense:e_solo");
  });

  it("RF-GAS-59 CA2: un hogar o una cuenta que nunca se importaron no se dan por borrados", () => {
    const { users, deletedHouseholds } = exclusionsOf(snapshotOf(), facts());
    expect([...users, ...deletedHouseholds]).toEqual([]);
  });

  it("RF-GAS-59 CA2 · RF-GAS-08: un gasto personal pasado a compartido en fogarr no vuelve, con sus partes, etiquetas y serie", () => {
    const base = baseDataset();
    const serie = { ...(base["RecurringSeries"]?.[0] as RawRow), id: "rs_pers", coupleId: null, ownerId: "u_ana", paidById: "u_ana", visibility: "PERSONAL", splitStrategy: "EQUAL", templateId: "e_pers1" };
    const data = edit("Expense", (rows) => rows.map((row) => (row["id"] === "e_pers1" ? { ...row, seriesId: "rs_pers" } : row)), { ...base, RecurringSeries: [...(base["RecurringSeries"] ?? []), serie] });
    const target = without([], { previousState: imported(data), movedExpenses: new Set(["p_u_ana|e_pers1"]) });
    const p = replan(data, target);
    expect(p.tables.expenses_expense.map((row) => row.id)).not.toContain("e_pers1");
    expect(p.tables.expenses_expense.map((row) => row.id)).toContain("e_pers2");
    for (const table of ["expenses_split", "expenses_expense_tag"] as const) expect(p.tables[table].filter((row) => row["expenseId"] === "e_pers1")).toEqual([]);
    expect(p.tables.expenses_recurring_series.map((row) => row.id)).toEqual(["rs_alq"]);
    expect(anomaly(p, "A-EXPENSE-MOVED")?.ids).toEqual(["e_pers1"]);
    // Por serie y fecha, solo si el que se pasó lo había creado fogarr: otro gasto de killbill con esa fecha sí llega.
    for (const [moved, arrives] of [["creado_en_fogarr", false], ["e_pers2", true]] as const) {
      const other = without([], { previousState: imported(data), movedExpenses: new Set([`p_u_ana|${moved}`]), movedOccurrences: new Map([["p_u_ana|rs_pers|2026-01-15", moved]]) });
      expect(replan(data, other).tables.expenses_expense.some((row) => row.id === "e_pers1"), moved).toBe(arrives);
    }
    // El mismo id en otro hogar no es ese gasto.
    expect(replan(data, without([], { movedExpenses: new Set(["c_pareja|e_pers1"]) })).tables.expenses_expense.map((row) => row.id)).toContain("e_pers1");
  });
});

describe("versiones de killbill (8.2)", () => {
  const rows = (names: readonly string[]) => names.map((name) => ({ name, finished: true }));
  const old = "20260201143107_link_expenses_to_settlements";

  it("RF-GAS-59 (versiones de killbill): admite cada versión conocida y ninguna otra", () => {
    KNOWN_KILLBILL_MIGRATIONS.forEach((name, index) => expect(knownVersion(rows([old, ...KNOWN_KILLBILL_MIGRATIONS.slice(0, index + 1)]))).toBe(name));
    const refused = (list: Array<{ name: string; finished: boolean }>) => expect(() => knownVersion(list)).toThrow(UnknownSourceVersionError);
    refused([]);
    refused(rows([old]));
    refused(rows(["20260705000000_rama_propia", ...KNOWN_KILLBILL_MIGRATIONS]));
    refused(rows([...KNOWN_KILLBILL_MIGRATIONS, "20990101000000_futura"]));
    // Desconocida con fecha intermedia, a medias, y una intermedia que falta.
    refused(rows([...KNOWN_KILLBILL_MIGRATIONS, "20261010000000_rama"]));
    refused([...rows(KNOWN_KILLBILL_MIGRATIONS.slice(0, 2)), { name: KNOWN_KILLBILL_MIGRATIONS[2], finished: false }]);
    refused(rows(KNOWN_KILLBILL_MIGRATIONS.filter((_, index) => index !== 2)));
  });

  it("RF-LIS-33 (cantidades decimales): llegan con tres decimales; la que no cabe se queda sin cantidad y con aviso", () => {
    const quantities: Record<string, RawRow[string]> = { it_1: 1.5, it_2: "0.25", it_3: 0.0001, it_5: 100_001, it_6: "1e-7" };
    const p = plan(edit("ShoppingListItem", (items) => items.map((row) => (String(row["id"]) in quantities ? { ...row, quantity: quantities[String(row["id"])] ?? null } : row))));
    expect(rowOf(p, "lists_item", "it_1")["quantity"]).toBe("1.500");
    expect(rowOf(p, "lists_item", "it_2")["quantity"]).toBe("0.250");
    for (const id of ["it_3", "it_5", "it_6"]) expect(rowOf(p, "lists_item", id)["quantity"], id).toBeNull();
    expect(anomaly(p, "A-ITEM-QUANTITY")?.ids).toEqual(["it_3", "it_5", "it_6", "it_12"]);
  });
});

describe("valores (3.4)", () => {
  it("parseCents acepta enteros y rechaza fracciones de céntimo sin redondear", () => {
    expect(parseCents(1050)).toBe(1050);
    expect(parseCents("1050")).toBe(1050);
    expect(parseCents("-200")).toBe(-200);
    expect(parseCents("1050.00")).toBe(1050);
    expect(parseCents("10.5")).toBeNaN();
    expect(parseCents(10.5)).toBeNaN();
    expect(parseCents(null)).toBeNaN();
    expect(parseCents("9007199254740993")).toBeNaN();
  });

  it("decimalToScale3 convierte un DOUBLE escrito como texto a 3 decimales sin pasar por float", () => {
    expect(decimalToScale3("1")).toBe("1.000");
    expect(decimalToScale3("1.5")).toBe("1.500");
    expect(decimalToScale3("0.3333333333")).toBe("0.333");
    expect(decimalToScale3("0.0005")).toBe("0.001");
    expect(decimalToScale3("2.0004999")).toBe("2.000");
    expect(decimalToScale3("1e-7")).toBe("0.000");
    expect(decimalToScale3("1.25e2")).toBe("125.000");
    expect(decimalToScale3("-0.4")).toBe("-0.400");
    expect(decimalToScale3("abc")).toBeNull();
  });

  it("parseInstant interpreta DATETIME(3) sin zona como UTC", () => {
    expect(parseInstant("2025-04-30 23:30:00.000").toISOString()).toBe("2025-04-30T23:30:00.000Z");
    expect(parseInstant("2025-04-30 23:30:00.5").toISOString()).toBe("2025-04-30T23:30:00.500Z");
    expect(() => parseInstant("30/04/2025")).toThrow(RangeError);
  });
});

describe("parseImportOptions (8.1)", () => {
  const args = ["--source", "mysql://lector:clave@host:3306/killbill", "--uploads", "/import/uploads"];

  it("aplica los valores por defecto y lee las opciones de ensayo", () => {
    expect(parseImportOptions(args)).toMatchObject({ dryRun: false, timezone: "Europe/Madrid", reportDir: "/data/import-killbill", onlyHouseholds: null, finalize: false });
    expect(parseImportOptions([...args, "--dry-run", "--only-households", "a, b", "--accept-source-drift"])).toMatchObject({ dryRun: true, onlyHouseholds: ["a", "b"], acceptSourceDrift: true });
    expect(parseImportOptions(["--skip-uploads"], { FOGARR_IMPORT_SOURCE_FILE: "/run/secrets/kb" }).sourceFile).toBe("/run/secrets/kb");
  });

  it("rechaza combinaciones no válidas", () => {
    expect(() => parseImportOptions([])).toThrow(OptionsError);
    expect(() => parseImportOptions(["--source", "postgres://x", "--skip-uploads"])).toThrow(OptionsError);
    expect(() => parseImportOptions(["--source", "mysql://x"])).toThrow(OptionsError);
    expect(() => parseImportOptions([...args, "--timezone", "Marte/Olimpo"])).toThrow(OptionsError);
    for (const bad of [["--finalize"], ["--finalize", "--skip-import", "--dry-run"], ["--skip-import", ...args], ["--finalize", "--skip-import", ...args], ["--finalize", "--only-households", "c1", ...args]]) expect(() => parseImportOptions(bad), bad.join(" ")).toThrow(OptionsError);
    expect(parseImportOptions(["--finalize", "--skip-import"], { FOGARR_IMPORT_SOURCE_FILE: "/run/secrets/x" })).toMatchObject({ finalize: true, skipImport: true });
    expect(() => parseImportOptions([...args, "--no-existe"])).toThrow(OptionsError);
  });
});

describe("control previo (8.5)", () => {
  it("RF-GAS-59: el dataset de prueba no tiene bloqueantes y el libro de killbill cuadra con su fórmula", () => {
    const anomalies = runPreflight(snapshotOf(), facts());
    expect(hasBlockers(anomalies)).toBe(false);
    expect(ledgerDrift(snapshotOf())).toEqual([]);
  });

  it("RF-GAS-59 CA3: detecta partes negativas, partes que no suman, repetidas e importes no válidos", () => {
    const data = edit("Split", (rows) => [
      ...rows.map((row) => (row["id"] === "s_e_nocat_u_ana" ? { ...row, amount: -50 } : row)),
      { ...rows[0], id: "s_dup", amount: 0 } as RawRow,
    ]);
    const found = codes(runPreflight(snapshotOf(data), facts()));
    expect(found).toEqual(expect.arrayContaining(["B-SPLIT-NEGATIVE", "B-SPLIT-SUM", "B-SPLIT-DUP"]));
  });

  it("bloquea importes con decimales, gastos ≤ 0, liquidaciones negativas o a sí mismo y monedas ajenas", () => {
    const data = withKillbillLedger({
      ...baseDataset(),
      Expense: baseDataset()["Expense"]!.map((row) => (row["id"] === "e_old" ? { ...row, amount: "10.5" } : row["id"] === "e_odd" ? { ...row, currency: "USD" } : row)),
      Settlement: baseDataset()["Settlement"]!.map((row) => (row["id"] === "st_pend" ? { ...row, amount: -1 } : row["id"] === "st_rej" ? { ...row, toUserId: "u_ana" } : row)),
    });
    const found = codes(runPreflight(snapshotOf(data), facts()));
    expect(found).toEqual(expect.arrayContaining(["B-AMOUNT-FORMAT", "B-CURRENCY", "B-SETTLEMENT-AMOUNT", "B-SETTLEMENT-SELF"]));
  });

  it("bloquea correos repetidos tras normalizar, colisiones con el destino, hashes ajenos y la falta de administrador", () => {
    const data = edit("User", (rows) => rows.map((row) => (row["id"] === "u_bea" ? { ...row, email: "ANA@example.test" } : row["id"] === "u_carl" ? { ...row, password: "texto-plano" } : { ...row, isAdmin: 0 })));
    const found = codes(runPreflight(snapshotOf(data), facts({ existingEmails: new Map([["dani@example.test", "otro"]]) })));
    expect(found).toEqual(expect.arrayContaining(["B-EMAIL-DUP", "B-TARGET-USER", "B-HASH-FORMAT", "B-NO-ADMIN"]));
  });

  it("bloquea espacios INDIVIDUAL, claves rotas, datos personales de invitados y categorías de sistema ausentes", () => {
    const data = withKillbillLedger({
      ...baseDataset(),
      Couple: [...baseDataset()["Couple"]!, { ...baseDataset()["Couple"]![0]!, id: "c_ind", type: "INDIVIDUAL" }],
      ShoppingList: [...baseDataset()["ShoppingList"]!, { ...baseDataset()["ShoppingList"]![1]!, id: "sl_gina", ownerId: "u_gina" }],
      Split: [...baseDataset()["Split"]!, { ...baseDataset()["Split"]![0]!, id: "s_fantasma", expenseId: "e_catpers", userId: "u_fantasma", amount: 0 }],
    });
    const found = codes(runPreflight(snapshotOf(data), facts({ systemCategories: new Map([["other", "sys_other"]]) })));
    expect(found).toEqual(expect.arrayContaining(["B-SPACE-INDIVIDUAL", "B-FK", "B-GUEST-PERSONAL", "B-SYSCAT-MISSING"]));
  });

  it("P-07: un libro de killbill descuadrado bloquea (B-LEDGER-DRIFT) salvo con --accept-source-drift", () => {
    const data = testDataset();
    data["LedgerEntry"] = data["LedgerEntry"]!.map((row, index) => (index === 0 ? { ...row, amount: Number(row["amount"]) + 1 } : row));
    const drift = runPreflight(snapshotOf(data), facts()).find((item) => item.code === "B-LEDGER-DRIFT");
    expect(drift?.severity).toBe("blocker");
    const accepted = runPreflight(snapshotOf(data), facts(), { acceptSourceDrift: true }).find((item) => item.code === "B-LEDGER-DRIFT");
    expect(accepted?.severity).toBe("warning");
  });
});

describe("saldos de referencia (8.6, V-1)", () => {
  it("killbillEqualShares da el céntimo sobrante a los primeros", () => {
    expect([...killbillEqualShares(1001, ["a", "b"]).values()]).toEqual([501, 500]);
    expect([...killbillEqualShares(1000, ["a", "b", "c"]).values()]).toEqual([334, 333, 333]);
  });

  it("la fórmula incluye a los miembros LEFT que pagaron y a todos los que tienen pertenencia", () => {
    const formula = sourceFormulaBalances(snapshotOf());
    // Fran pagó 4000, su parte 1000 y recibió una liquidación confirmada de 1000.
    expect(formula.get("c_pisokb")?.get("u_fran")).toBe(4000 - 1000 - 1000);
    for (const balances of formula.values()) expect([...balances.values()].reduce((a, b) => a + b, 0)).toBe(0);
  });
});

describe("plan: hogares, usuarios y miembros (4.1 a 4.3)", () => {
  const p = plan();

  it("COUPLE → HOME, GROUP → GROUP y EPHEMERAL → GROUP archivado sin expiresAt, con nombre por defecto", () => {
    expect(rowOf(p, "core_household", "c_pareja")).toMatchObject({ type: "HOME", status: "ACTIVE", name: "Casa", timezone: "Europe/Madrid", currency: "EUR" });
    expect(rowOf(p, "core_household", "c_pisokb")).toMatchObject({ type: "GROUP", status: "ACTIVE" });
    const viaje = rowOf(p, "core_household", "c_viaje");
    expect(viaje).toMatchObject({ type: "GROUP", status: "ARCHIVED", name: "Mi viaje", expiresAt: null });
    expect(viaje["archivedAt"]).toEqual(TEST_NOW);
    expect(anomaly(p, "A-EPHEMERAL-ARCHIVED")?.ids).toEqual(["c_viaje"]);
  });

  it("crea un hogar PERSONAL con su miembro OWNER por cada usuario que no es invitado, y sus módulos", () => {
    const personal = rowsOf(p, "core_household").filter((row) => row["type"] === "PERSONAL").map((row) => row.id);
    expect(personal.sort()).toEqual(["p_u_ana", "p_u_bea", "p_u_carl", "p_u_dani", "p_u_fran", "p_u_hugo"]);
    expect(rowOf(p, "core_member", "pm_u_ana")).toMatchObject({ householdId: "p_u_ana", role: "OWNER", status: "ACTIVE", avatar: "🦊" });
    expect(p.modules.filter((item) => item.householdId === "c_viaje").map((item) => item.moduleId)).toEqual(["expenses", "lists"]);
  });

  it("copia el hash bcrypt sin tocarlo, normaliza el correo y no crea cuenta para invitados ni sin contraseña", () => {
    expect(rowOf(p, "core_user", "u_ana")).toMatchObject({ email: "ana@example.test", emailVerified: true, isInstanceAdmin: true, image: null });
    expect(rowOf(p, "core_account", "cred_u_ana")).toMatchObject({ userId: "u_ana", accountId: "u_ana", providerId: "credential", password: baseDataset()["User"]![0]!["password"] });
    expect(rowOf(p, "core_user", "u_gina")).toMatchObject({ isGuest: true, email: null });
    expect(rowsOf(p, "core_account").map((row) => row.id)).not.toContain("cred_u_gina");
    expect(rowsOf(p, "core_account").map((row) => row.id)).not.toContain("cred_u_hugo");
    expect(anomaly(p, "A-NO-PASSWORD")?.ids).toEqual(["u_hugo"]);
  });

  it("RF-GAS-16: deshace el empate de joinedAt para que el orden canónico de fogarr sea el de killbill", () => {
    const ana = rowOf(p, "core_member", "mb_2");
    const bea = rowOf(p, "core_member", "mb_1");
    expect((bea["joinedAt"] as Date).getTime() - (ana["joinedAt"] as Date).getTime()).toBe(1);
    expect(anomaly(p, "A-JOINEDAT-TIE")?.ids).toEqual(["mb_1"]);
    const order = canonicalMemberOrder([ana, bea].map((row) => ({ id: row.id, joinedAt: row["joinedAt"] as Date })));
    expect(order.map((row) => row.id)).toEqual(["mb_2", "mb_1"]);
  });

  it("migra los miembros LEFT, pasa los invitados a LIMITED y no copia avatares de imagen", () => {
    expect(rowOf(p, "core_member", "mp_fran")).toMatchObject({ status: "LEFT", role: "MEMBER" });
    expect(rowOf(p, "core_member", "mv_gina")).toMatchObject({ role: "LIMITED" });
    expect(anomaly(p, "A-GUEST-ROLE")?.ids).toEqual(["mv_gina"]);
    expect(rowOf(p, "core_member", "mb_1")["avatar"]).toBeNull();
    expect(anomaly(p, "A-AVATAR-IMAGE")?.ids).toContain("mb_1");
  });

  it("asciende a OWNER al miembro activo más antiguo si el hogar no tiene ninguno", () => {
    const data = edit("Membership", (rows) => rows.map((row) => (row["id"] === "mp_carl" ? { ...row, role: "MEMBER" } : row)));
    const promoted = plan(data);
    expect(rowOf(promoted, "core_member", "mp_ana")["role"]).toBe("OWNER");
    expect(anomaly(promoted, "A-OWNER-PROMOTED")?.ids).toEqual(["mp_ana"]);
  });
});

describe("plan: gastos, partes y tickets (4.5 a 4.7)", () => {
  const p = plan();

  it("materializa las partes de un gasto sin partes a partes iguales con el resto para el primero de killbill", () => {
    const parts = rowsOf(p, "expenses_split").filter((row) => row["expenseId"] === "e_old");
    expect(parts.map((row) => [row.id, row["memberId"], row["amountCents"]])).toEqual([
      ["sp_e_old_mb_2", "mb_2", 501],
      ["sp_e_old_mb_1", "mb_1", 500],
    ]);
    expect(rowOf(p, "expenses_expense", "e_old")["splitStrategy"]).toBe("EQUAL");
    expect(anomaly(p, "A-SPLIT-MATERIALIZED")?.ids).toEqual(["e_old"]);
  });

  it("convierte la fecha a fecha civil en la zona indicada y sin categoría usa `other`", () => {
    expect(rowOf(p, "expenses_expense", "e_nocat")).toMatchObject({ date: "2025-05-01", categoryId: "sys_other" });
    expect(rowOf(p, "expenses_expense", "e_old")["categoryId"]).toBe("sys_food");
    expect(p.info.categoryNullCount).toBe(1);
  });

  it("infiere la estrategia: CUSTOM si las partes contradicen EQUAL, ITEMIZED con líneas asignadas, EQUAL si cuadran", () => {
    expect(rowOf(p, "expenses_expense", "e_strategy")["splitStrategy"]).toBe("CUSTOM");
    expect(anomaly(p, "A-STRATEGY-CHANGED")?.ids).toContain("e_strategy");
    expect(rowOf(p, "expenses_expense", "e_ticket")["splitStrategy"]).toBe("ITEMIZED");
    expect(rowOf(p, "expenses_expense", "e_odd")["splitStrategy"]).toBe("EQUAL");
  });

  it("clona en el hogar la categoría personal usada en un gasto compartido (A-CROSS-REF)", () => {
    expect(rowOf(p, "expenses_expense", "e_catpers")["categoryId"]).toBe("kc_hobby_c_pareja");
    expect(rowOf(p, "expenses_category", "kc_hobby_c_pareja")).toMatchObject({ householdId: "c_pareja", key: "hobbies", name: "Aficiones", isSystem: false });
    expect(rowOf(p, "expenses_category", "kc_hobby")["householdId"]).toBe("p_u_ana");
    expect(anomaly(p, "A-CROSS-REF")?.ids).toContain("e_catpers:category");
    expect(anomaly(p, "A-CATEGORY-STYLE")?.ids).toEqual(["kc_clean"]);
  });

  it("el gasto pagado por un miembro LEFT conserva su pagador y sus partes literales", () => {
    expect(rowOf(p, "expenses_expense", "e_fran")["paidByMemberId"]).toBe("mp_fran");
    expect(rowsOf(p, "expenses_split").filter((row) => row["expenseId"] === "e_fran").map((row) => row["amountCents"])).toEqual([1000, 1000, 1000, 1000]);
  });

  it("un gasto personal tiene una única parte por el total a nombre del dueño y conserva su huella", () => {
    expect(rowOf(p, "expenses_split", "sp_e_pers1_pm_u_ana")).toMatchObject({ memberId: "pm_u_ana", amountCents: 900 });
    expect(rowOf(p, "expenses_expense", "e_pers1")).toMatchObject({ householdId: "p_u_ana", importFingerprint: "a".repeat(64) });
    expect(rowOf(p, "expenses_expense", "e_pers2")["paidByMemberId"]).toBe("pm_u_ana");
    expect(anomaly(p, "A-PERSONAL-PAYER")?.ids).toEqual(["e_pers2"]);
  });

  it("la huella de un gasto compartido va a una lápida del hogar personal del dueño", () => {
    const data = edit("Expense", (rows) => rows.map((row) => (row["id"] === "e_odd" ? { ...row, importFingerprint: "b".repeat(64) } : row)));
    const moved = plan(data);
    expect(rowOf(moved, "expenses_expense", "e_odd")["importFingerprint"]).toBeNull();
    expect(rowOf(moved, "expenses_import_tombstone", "it_e_odd")).toMatchObject({ householdId: "p_u_carl", importFingerprint: "b".repeat(64), movedExpenseId: "e_odd" });
  });

  it("convierte la cantidad de las líneas a 3 decimales, conserva descuentos y anota asignados sin pertenencia", () => {
    expect(rowOf(p, "expenses_receipt_line_item", "li_2")).toMatchObject({ quantity: "1.500", unitPriceCents: 1600, totalCents: 2400 });
    expect(rowOf(p, "expenses_receipt_line_item", "li_3")["totalCents"]).toBe(-200);
    expect(rowsOf(p, "expenses_receipt_line_assignee").map((row) => [row.id, row["memberId"]])).toEqual([
      ["la_li_1", "mp_carl"],
      ["la_li_2", "mp_dani"],
      ["la_li_4", "mp_carl"],
      ["la_li_5", "mp_dani"],
    ]);
    expect(anomaly(p, "A-LINE-ASSIGNEE")?.ids).toEqual(["li_3"]);
  });

  it("crea un miembro sintético REMOVED para un usuario sin pertenencia que aparece en la contabilidad", () => {
    const data = withKillbillLedger({
      ...baseDataset(),
      Split: baseDataset()["Split"]!.map((row) => (row["id"] === "s_e_odd_u_dani" ? { ...row, userId: "u_hugo" } : row)),
    });
    const synth = plan(data);
    expect(rowOf(synth, "core_member", "mx_c_pisokb_u_hugo")).toMatchObject({ status: "REMOVED", role: "MEMBER", userId: "u_hugo" });
    expect(anomaly(synth, "A-MEMBER-SYNTH")?.ids).toEqual(["mx_c_pisokb_u_hugo"]);
  });
});

// ---------------------------------------------------------------------------------------
// Regla 2 de 4.5: ITEMIZED solo si el reparto por líneas de fogarr reproduce las partes.

interface ItemizedVector {
  name: string;
  amountCents: number;
  order: string[];
  participants: string[];
  lines: Array<[number, string[]]>;
  expected?: number[];
  error?: string;
}

/**
 * Dataset con un espacio `c_vec` cuyos miembros siguen el orden del vector (`joinedAt`
 * creciente) y un gasto `e_vec` con las partes (en orden canónico de participantes) y las
 * líneas dadas. killbill solo admite UN asignado por línea: los vectores con varios no son
 * representables y se filtran antes.
 */
function vectorDataset(vector: ItemizedVector, parts: readonly number[]): RawDataset {
  const base = baseDataset();
  const uid = (memberKey: string) => `u_vec_${memberKey}`;
  const known = vector.participants.filter((key) => vector.order.includes(key));
  const canonicalParticipants = [...known].sort((a, b) => vector.order.indexOf(a) - vector.order.indexOf(b));
  return withKillbillLedger({
    ...base,
    User: [...(base["User"] ?? []), ...vector.order.map((key) => user(uid(key), `Vector ${key}`, `${key}@vector.test`))],
    Couple: [
      ...(base["Couple"] ?? []),
      { id: "c_vec", name: "Vectores", code: "codigo-vec", createdAt: "2025-01-01 00:00:00.000", archivedAt: null, createdById: uid(vector.order[0] as string), expiresAt: null, status: "ACTIVE", type: "GROUP" },
    ],
    Membership: [...(base["Membership"] ?? []), ...vector.order.map((key, index) => membership(`mv_${key}`, "c_vec", uid(key), index === 0 ? "OWNER" : "MEMBER", `2025-02-0${index + 1} 10:00:00`))],
    Expense: [...(base["Expense"] ?? []), expense("e_vec", vector.amountCents, uid(canonicalParticipants[0] as string), "c_vec", "2026-04-01 12:00:00", { splitStrategy: "ITEMIZED" })],
    Split: [...(base["Split"] ?? []), ...canonicalParticipants.map((key, index) => split("e_vec", uid(key), parts[index] ?? 0))],
    ReceiptLineItem: [
      ...(base["ReceiptLineItem"] ?? []),
      ...vector.lines.map(([total, assignees], index) => line(`lv_${index}`, "e_vec", `Línea ${index}`, 1, total, total, index, assignees[0] ? uid(assignees[0]) : null)),
    ],
  });
}

describe("plan: ITEMIZED solo si reproduce las partes de origen (4.5, regla 2)", () => {
  const p = plan();
  // Representables en killbill (un asignado por línea como mucho) y con alguna línea asignada:
  // sin ninguna, la regla 2 no se aplica (el gasto se etiqueta por las reglas 3 a 5). Con un
  // único participante no hay a quién mover el céntimo de la segunda mitad de la prueba.
  const representable = (itemizedVectors.itemized as unknown as ItemizedVector[]).filter(
    (vector) =>
      vector.participants.length >= 2 &&
      vector.lines.every(([, assignees]) => assignees.length <= 1) &&
      vector.lines.some(([, assignees]) => assignees.length === 1),
  );

  it("RF-GAS-59 CA4: el ticket cuyo reparto por líneas da sus partes queda ITEMIZED; el que no, CUSTOM con A-ITEMIZED-AS-CUSTOM y sus líneas", () => {
    expect(rowOf(p, "expenses_expense", "e_ticket")["splitStrategy"]).toBe("ITEMIZED");
    expect(rowOf(p, "expenses_expense", "e_ticket_kb")["splitStrategy"]).toBe("CUSTOM");
    expect(p.anomalies.find((item) => item.code === "A-ITEMIZED-AS-CUSTOM")).toMatchObject({
      severity: "warning",
      ids: ["e_ticket_kb"],
      details: [{ household: "c_pisokb", source: "400 / 1000", itemized: "350 / 1050", reason: "partes distintas" }],
    });
    // Las partes se copian literalmente y las líneas con sus asignados se conservan.
    expect(rowsOf(p, "expenses_split").filter((row) => row["expenseId"] === "e_ticket_kb").map((row) => [row["memberId"], row["amountCents"]])).toEqual([
      ["mp_carl", 400],
      ["mp_dani", 1000],
    ]);
    expect(rowsOf(p, "expenses_receipt_line_item").filter((row) => row["expenseId"] === "e_ticket_kb").map((row) => row.id)).toEqual(["li_4", "li_5"]);
    // killbill decía ITEMIZED: el cambio de etiqueta se anota también como A-STRATEGY-CHANGED.
    expect(anomaly(p, "A-STRATEGY-CHANGED")?.ids).toContain("e_ticket_kb");
    expect(anomaly(p, "A-STRATEGY-CHANGED")?.ids).not.toContain("e_ticket");
    expect(hasBlockers(p.anomalies)).toBe(false);
  });

  it("RF-GAS-59 CA4: oráculo itemized.json: con las partes del vector el gasto queda ITEMIZED y con un céntimo movido, CUSTOM", () => {
    expect(representable.filter((vector) => vector.expected).length).toBeGreaterThanOrEqual(10);
    for (const vector of representable) {
      if (vector.expected) {
        const ok = plan(vectorDataset(vector, vector.expected));
        expect(rowOf(ok, "expenses_expense", "e_vec")["splitStrategy"], vector.name).toBe("ITEMIZED");
        expect(anomaly(ok, "A-ITEMIZED-AS-CUSTOM")?.ids ?? [], vector.name).not.toContain("e_vec");
        // Las líneas llegan en céntimos tal cual.
        const lines = rowsOf(ok, "expenses_receipt_line_item").filter((row) => row["expenseId"] === "e_vec");
        expect(lines.map((row) => row["totalCents"]), vector.name).toEqual(vector.lines.map(([total]) => total));

        // Un céntimo de una parte a otra (Σ = importe, sin negativas): ya no lo reproduce.
        const from = vector.expected.findIndex((cents) => cents > 0);
        const to = from === 0 ? 1 : 0;
        const moved = vector.expected.map((cents, index) => (index === from ? cents - 1 : index === to ? cents + 1 : cents));
        const off = plan(vectorDataset(vector, moved));
        expect(rowOf(off, "expenses_expense", "e_vec")["splitStrategy"], vector.name).toBe("CUSTOM");
        expect(anomaly(off, "A-ITEMIZED-AS-CUSTOM")?.ids, vector.name).toContain("e_vec");
      } else if (vector.lines.length > 0) {
        // Lo que el dominio rechaza (parte negativa, asignado sin parte…) nunca queda ITEMIZED.
        const known = vector.participants.filter((key) => vector.order.includes(key));
        const rejected = plan(vectorDataset(vector, known.map((_, index) => (index === 0 ? vector.amountCents : 0))));
        expect(rowOf(rejected, "expenses_expense", "e_vec")["splitStrategy"], vector.name).not.toBe("ITEMIZED");
      }
    }
  });

  it("RF-GAS-59 CA4: oráculo itemized.json (lineTotals): la cantidad migrada a 3 decimales reproduce el total en céntimos de killbill", () => {
    const vectors = itemizedVectors.lineTotals as Array<{ quantity: string; unitPriceCents: number; expected: number }>;
    const data = edit("ReceiptLineItem", (rows) => [
      ...rows,
      ...vectors.map((vector, index) => ({ ...line(`lt_${index}`, "e_odd", `Total ${index}`, 1, vector.unitPriceCents, vector.expected, index, null), quantity: vector.quantity })),
    ]);
    const lines = plan(data).tables.expenses_receipt_line_item;
    vectors.forEach((vector, index) => {
      const row = lines.find((item) => item.id === `lt_${index}`) as Row;
      expect(row["totalCents"]).toBe(vector.expected);
      expect(lineTotalCents(String(row["quantity"]), Number(row["unitPriceCents"])), vector.quantity).toBe(vector.expected);
    });
  });

  it("RF-GAS-59 CA4: una línea asignada a quien no tiene parte en el gasto se migra sin asignado (A-LINE-ASSIGNEE) para que el gasto siga siendo editable", () => {
    const data = edit("ReceiptLineItem", (rows) => rows.map((row) => (row["id"] === "li_4" ? { ...row, assignedToId: "u_ana" } : row)));
    const moved = plan(data);
    expect(rowsOf(moved, "expenses_receipt_line_assignee").map((row) => row.id)).not.toContain("la_li_4");
    expect(anomaly(moved, "A-LINE-ASSIGNEE")?.ids).toEqual(["li_3", "li_4"]);
    expect(moved.anomalies.find((item) => item.code === "A-LINE-ASSIGNEE")?.details).toContainEqual({ household: "c_pisokb", expense: "e_ticket_kb", reason: "sin parte en el gasto" });
  });

  it("RF-GAS-59 CA4: confirmItemized ordena las partes por el orden canónico de destino y rechaza lo que el servidor no podría recalcular", () => {
    const position = new Map([
      ["a", 0],
      ["b", 1],
    ]);
    // 101 céntimos comunes: el sobrante va al primero en orden canónico, no al primero de la lista.
    const common = [{ totalCents: 101, assigneeMemberIds: [] }];
    expect(confirmItemized(101, [{ memberId: "b", amountCents: 50 }, { memberId: "a", amountCents: 51 }], common, position)).toEqual({ ok: true });
    expect(confirmItemized(101, [{ memberId: "b", amountCents: 51 }, { memberId: "a", amountCents: 50 }], common, position)).toEqual({ ok: false, source: [50, 51], itemized: [51, 50], reason: "partes distintas" });
    const negative = [
      { totalCents: 900, assigneeMemberIds: ["a"] },
      { totalCents: -800, assigneeMemberIds: ["b"] },
    ];
    expect(confirmItemized(100, [{ memberId: "a", amountCents: 100 }, { memberId: "b", amountCents: 0 }], negative, position)).toMatchObject({ ok: false, reason: "SPLIT_NEGATIVE" });
  });
});

describe("plan: liquidaciones, presupuestos, series y etiquetas (4.8 a 4.12)", () => {
  const p = plan();

  it("RF-GAS-59 CA3, RF-GAS-39 CA3: omite las liquidaciones de 0 € con A-SETTLEMENT-ZERO, resuelve las confirmadas y rechazadas y el creador es el deudor", () => {
    expect(rowsOf(p, "expenses_settlement").map((row) => row.id)).not.toContain("st_zero");
    expect(anomaly(p, "A-SETTLEMENT-ZERO")?.ids).toEqual(["st_zero"]);
    expect(rowOf(p, "expenses_settlement", "st_conf")).toMatchObject({ fromMemberId: "mb_1", toMemberId: "mb_2", createdByMemberId: "mb_1", resolvedByMemberId: "mb_2", status: "CONFIRMED" });
    expect(rowOf(p, "expenses_settlement", "st_pend")).toMatchObject({ resolvedByMemberId: null, resolvedAt: null });
    expect(p.sourceCounts["Settlement"]?.omitted).toEqual({ "importe 0 (A-SETTLEMENT-ZERO)": 1 });
  });

  it("02-gastos pregunta 8: cada mes es una regla de un mes y la del mes de la migración queda indefinida", () => {
    expect(rowOf(p, "expenses_budget", "b_oct")).toMatchObject({ categoryId: "sys_food", validFrom: "2026-10-01", validTo: "2026-11-01" });
    expect(rowOf(p, "expenses_budget", "b_nov")).toMatchObject({ validFrom: "2026-11-01", validTo: "2026-12-01" });
    expect(rowOf(p, "expenses_budget", "b_dic")).toMatchObject({ validFrom: "2026-12-01", validTo: null });
    expect(p.info.indefiniteBudgets.map((item) => item.id)).toEqual(["b_dic"]);
    expect(anomaly(p, "A-BUDGET-SKIPPED")?.ids).toEqual(["b_week"]);
  });

  it("vuelca la plantilla desigual en la serie: CUSTOM, sin allParticipants y con sus partes", () => {
    expect(rowOf(p, "expenses_recurring_series", "rs_alq")).toMatchObject({
      householdId: "c_pisokb",
      amountCents: 1000,
      paidByMemberId: "mp_carl",
      splitStrategy: "CUSTOM",
      allParticipants: false,
      unit: "MONTH",
      every: 1,
      anchorDay: 1,
      startDate: "2026-11-01",
      nextRunDate: "2027-01-01",
      status: "ACTIVE",
    });
    expect(rowsOf(p, "expenses_recurring_split").map((row) => [row.id, row["amountCents"]])).toEqual([
      ["rs_rs_alq_mp_ana", 500],
      ["rs_rs_alq_mp_carl", 300],
      ["rs_rs_alq_mp_dani", 200],
    ]);
    expect(rowOf(p, "expenses_expense", "e_alq2")).toMatchObject({ seriesId: "rs_alq", occurrenceDate: "2026-12-01" });
  });

  it("una serie activa sin plantilla queda ENDED con A-SERIES-NO-TEMPLATE", () => {
    const data = edit("RecurringSeries", (rows) => rows.map((row) => ({ ...row, templateId: null })));
    const ended = plan(data);
    expect(rowOf(ended, "expenses_recurring_series", "rs_alq")).toMatchObject({ status: "ENDED", allParticipants: true, splitStrategy: "EQUAL", tagIds: [] });
    expect(anomaly(ended, "A-SERIES-NO-TEMPLATE")?.ids).toEqual(["rs_alq"]);
  });

  it("fusiona las etiquetas personales con el mismo nombre normalizado y resuelve por nombre las que cruzan hogares", () => {
    expect(rowsOf(p, "expenses_tag").map((row) => row.id).sort()).toEqual(["tg_cafe1", "tg_cafe2", "tg_viaje1"]);
    expect(rowOf(p, "expenses_tag", "tg_cafe1")).toMatchObject({ name: "Café", nameNormalized: "café", householdId: "c_pareja" });
    expect(rowOf(p, "expenses_tag", "tg_cafe2")).toMatchObject({ name: "CAFÉ", nameNormalized: "café", householdId: "p_u_ana" });
    expect(anomaly(p, "A-TAG-MERGED")?.ids).toEqual(["tg_viaje2"]);
    expect(anomaly(p, "A-CROSS-REF")?.ids).toContain("e_catpers:tag:tg_cafe2");
    expect(rowsOf(p, "expenses_expense_tag").map((row) => row.id).sort()).toEqual(["et_e_catpers_tg_cafe1", "et_e_pers1_tg_viaje1"]);
  });

  it("dos etiquetas de un mismo hogar que solo difieren en mayúsculas se fusionan en la más antigua", () => {
    const data = edit("Tag", (rows) => rows.map((row) => (row["id"] === "tg_cafe2" ? { ...row, coupleId: "c_pareja", ownerId: null } : row)));
    const merged = plan(data);
    expect(anomaly(merged, "A-TAG-MERGED")?.ids.sort()).toEqual(["tg_cafe2", "tg_viaje2"]);
    expect(rowsOf(merged, "expenses_expense_tag").filter((row) => row["expenseId"] === "e_catpers").map((row) => row["tagId"])).toEqual(["tg_cafe1"]);
  });
});

describe("plan: listas (4.13)", () => {
  const p = plan();

  it("RF-LIS-33: conserva listas, artículos, orden, marcas y autor de la marca, y traduce las nueve claves de pasillo", () => {
    expect(rowOf(p, "lists_list", "sl_compra")).toMatchObject({ householdId: "c_pisokb", type: "SHOPPING", visibility: "HOUSEHOLD", ownerMemberId: null, revision: 0, createdByMemberId: "mp_carl" });
    expect(rowOf(p, "lists_list", "sl_ana")["householdId"]).toBe("p_u_ana");
    const items = rowsOf(p, "lists_item").filter((row) => row["listId"] === "sl_compra");
    expect(items).toHaveLength(10);
    expect(new Set(items.map((row) => row["aisleKey"]).filter((key) => key !== null))).toEqual(new Set(Object.values(KILLBILL_AISLES)));
    expect(rowOf(p, "lists_item", "it_4")).toMatchObject({ isChecked: true, checkedByMemberId: "mp_carl" });
    expect(rowOf(p, "lists_item", "it_2")).toMatchObject({ quantity: "2.000", unit: "l" });
    expect(rowOf(p, "lists_item", "it_3")).toMatchObject({ isChecked: false, checkedAt: null, checkedByMemberId: null });
  });

  it("un pasillo desconocido y una cantidad ≤ 0 quedan a NULL con aviso", () => {
    expect(rowOf(p, "lists_item", "it_11")["aisleKey"]).toBeNull();
    expect(anomaly(p, "A-AISLE-UNKNOWN")?.ids).toEqual(["it_11"]);
    expect(rowOf(p, "lists_item", "it_12")["quantity"]).toBeNull();
    expect(anomaly(p, "A-ITEM-QUANTITY")?.ids).toEqual(["it_12"]);
  });
});

describe("plan: libro mayor, recuentos y determinismo (4.9, 8.6)", () => {
  const p = plan();

  it("RF-GAS-59 CA1: el libro regenerado da por miembro el mismo saldo que la fórmula de killbill y suma 0", () => {
    for (const [householdId, reference] of p.reference.formula) {
      const entries = p.ledger.transactions.filter((tx) => tx.householdId === householdId).flatMap((tx) => tx.entries);
      const balances = balancesFromEntries(entries);
      for (const [memberId, cents] of reference) expect(balances.get(memberId) ?? 0, `${householdId}/${memberId}`).toBe(cents);
      expect([...balances.values()].reduce((a, b) => a + b, 0)).toBe(0);
    }
    for (const tx of p.ledger.transactions) expect(tx.entries.reduce((total, entry) => total + entry.amountCents, 0)).toBe(0);
    expect(p.ledger.transactions.filter((tx) => tx.kind === "SETTLEMENT").map((tx) => tx.settlementId).sort()).toEqual(["st_conf", "st_piso"]);
  });

  it("V-3: en cada tabla de origen, filas de origen = migradas + omitidas con motivo", () => {
    for (const [table, count] of Object.entries(p.sourceCounts)) {
      const omitted = Object.values(count.omitted).reduce((a, b) => a + b, 0);
      expect(count.source, table).toBe(count.migrated + omitted);
    }
    expect(p.created["hogar personal"]).toBe(6);
  });

  it("es determinista: el mismo origen produce el mismo plan", () => {
    expect(JSON.stringify(plan().tables)).toBe(JSON.stringify(p.tables));
  });

  it("--only-households limita el plan a los hogares pedidos y a sus usuarios", () => {
    const subset = plan(testDataset(), ["c_pareja"]);
    expect([...subset.households.keys()]).toEqual(["c_pareja"]);
    expect(rowsOf(subset, "core_user").map((row) => row.id).sort()).toEqual(["u_ana", "u_bea"]);
    expect(subset.sourceCounts["Expense"]?.omitted["--only-households"]).toBeGreaterThan(0);
  });

  it("A-STALE lista lo importado antes que ya no está en el origen", () => {
    expect(staleRows({ expenses_expense: ["e_old", "e_borrado"] }, p)?.ids).toEqual(["expenses_expense:e_borrado"]);
    expect(staleRows(undefined, p)).toBeNull();
  });
});

/** Copia de `uploads` con los tickets del dataset: JPEG y PNG por sus bytes mágicos, y uno «roto». */
function uploadsWithReceipts(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "fogarr-kb-uploads-"));
  writeFileSync(path.join(dir, RECEIPT_JPEG), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]));
  writeFileSync(path.join(dir, RECEIPT_PNG), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
  writeFileSync(path.join(dir, RECEIPT_BROKEN), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
  return dir;
}

describe("ficheros de tickets (apartado 6)", () => {
  it("solo sigue rutas /uploads/<nombre> sin separadores", () => {
    expect(receiptFileName("/uploads/abc-123.jpg")).toBe("abc-123.jpg");
    expect(receiptFileName("/uploads/../etc/passwd")).toBeNull();
    expect(receiptFileName("https://example.test/a.jpg")).toBeNull();
    expect(receiptFileName("/uploads/")).toBeNull();
  });

  it("reconoce JPEG, PNG y WebP por sus bytes mágicos", () => {
    expect(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffImage(new TextEncoder().encode("RIFF0000WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(new TextEncoder().encode("GIF89a"))).toBeNull();
  });

  it("RF-GAS-59 CA4: el identificador del adjunto migrado es kb_ + hash, estable y de 43 caracteres aunque el hogar y el nombre sean largos", () => {
    // Longitud real: nombre `<uuid>.jpg` de killbill y hogar personal `p_<cuid>`. El formato
    // anterior (`kb_<uuid>_<householdId>`) daba 67 caracteres, más que los 64 del contrato.
    const fileName = "3f2504e0-4f89-41d3-9a0c-0305e82c3301.jpg";
    const household = "p_cm5x0r9k00001abcdefghijkl";
    const id = receiptAttachmentId(fileName, household);
    expect(id).toMatch(/^kb_[0-9a-f]{40}$/);
    expect(id).toHaveLength(43);
    expect(`kb_${fileName.replace(/\.jpg$/, "")}_${household}`.length).toBeGreaterThan(64);
    expect(receiptAttachmentId(fileName, household)).toBe(id);
    expect(receiptAttachmentId(fileName, "c_otro")).not.toBe(id);
    expect(receiptAttachmentId(`${"x".repeat(180)}.jpg`, "h".repeat(191))).toHaveLength(43);
    // Cabe en el esquema de identificadores del contrato (`attachmentId`, `replacesAttachmentId`).
    expect(receiptSetInputSchema.safeParse({ attachmentId: id, replacesAttachmentId: id }).success).toBe(true);
    // El plan lo anota en cada ticket (la fase 6 lo usa al copiar) y relanzarlo da el mismo.
    const receipts = plan().info.receipts;
    expect(receipts).toContainEqual(expect.objectContaining({ expenseId: "e_ticket", attachmentId: receiptAttachmentId("no-existe.jpg", "c_pisokb") }));
    expect(plan().info.receipts).toEqual(receipts);
  });

  it("RF-GAS-59 CA3: anota los tickets cuyo fichero falta", () => {
    const analysis = analyzeReceipts(plan().info.receipts, "/ruta/que/no/existe");
    expect(analysis).toMatchObject({ referenced: 5, missing: 5, found: 0 });
    expect(analysis.anomalies.map((item) => item.code)).toEqual(["A-RECEIPT-MISSING"]);
  });

  describe("copia (pasos 4 a 6)", () => {
    const uploads = uploadsWithReceipts();
    afterAll(() => rmSync(uploads, { recursive: true, force: true }));

    it("RF-GAS-59 CA5: un adjunto por fichero y hogar, con un enlace por gasto: las instancias de una serie comparten el suyo", () => {
      const receipts = plan().info.receipts;
      const analysis = analyzeReceipts(receipts, uploads);
      expect(analysis).toMatchObject({ referenced: 5, missing: 1, found: 3 });
      const jobs = receiptJobs(receipts, analysis);
      expect(jobs.map((job) => [job.fileName, job.householdId, job.expenseIds])).toEqual(
        expect.arrayContaining([
          [RECEIPT_JPEG, "c_pisokb", ["e_alq", "e_alq2"]],
          [RECEIPT_PNG, "c_pisokb", ["e_ticket_kb"]],
          [RECEIPT_BROKEN, "c_pareja", ["e_strategy"]],
        ]),
      );
      expect(jobs).toHaveLength(3);
      const series = jobs.find((job) => job.fileName === RECEIPT_JPEG);
      // Paso 5: fecha y autor del primer gasto que lo usa (creador o, si no, pagador).
      expect(series).toMatchObject({ attachmentId: receiptAttachmentId(RECEIPT_JPEG, "c_pisokb"), uploadedByMemberId: "mp_carl" });
      expect(series?.createdAt.toISOString()).toBe("2026-11-01T12:00:00.000Z");
      // Determinista: relanzar produce los mismos trabajos.
      expect(receiptJobs(plan().info.receipts, analyzeReceipts(plan().info.receipts, uploads))).toEqual(jobs);
    });

    it("RF-GAS-59 CA3: V-6 cuenta como informados los ausentes y los rechazados por tipo", () => {
      const receipts = plan().info.receipts;
      const reported = reportedReceiptExpenses(receipts, [
        { code: "A-RECEIPT-MISSING", severity: "warning", count: 1, ids: ["e_ticket"] },
        { code: "A-RECEIPT-TYPE", severity: "warning", count: 1, ids: [RECEIPT_BROKEN] },
      ]);
      expect([...reported].sort()).toEqual(["e_strategy", "e_ticket"]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Orquestación con origen y destino falsos

interface ReceiptFakeOptions {
  freeBytes?: number | null;
  copy?: Partial<ReceiptCopyResult>;
  v6Ok?: boolean;
}

function fakes(snapshot: SourceSnapshot, options: { verificationOk?: boolean; sealed?: boolean; readError?: Error; keptPasswords?: string[]; keptFields?: KeptField[]; keptOwners?: string[]; receipts?: ReceiptFakeOptions; facts?: Partial<TargetFacts> } = {}) {
  const log: string[] = [];
  let sealed = options.sealed ?? false;
  const source: ImportSource = {
    async read() {
      log.push("read");
      if (options.readError) throw options.readError;
      return snapshot;
    },
    async close() {},
  };
  const verification: VerificationResult = { ok: options.verificationOk ?? true, checks: [{ code: "V-1", ok: options.verificationOk ?? true }], balances: [], checksums: [] };
  const target: ImportTarget = {
    async facts() {
      return facts({ ...options.facts, previousState: sealed ? { toolVersion: 1, importedAt: "", source: snapshot.fingerprint, counts: {}, ids: {}, sealed: true } : null });
    },
    async withTransaction(work) {
      log.push("begin");
      const result = await work({
        async load() {
          log.push("load");
          return { keptPasswords: options.keptPasswords ?? [], keptFields: options.keptFields ?? [], keptOwners: options.keptOwners ?? [], deletedInFogarr: [], returnedCategories: [], untaggedExpenses: [], replacedTags: [], replacedOccurrences: [], tables: { expenses_expense: { created: 1, updated: 0, unchanged: 0, replaced: 0 } }, modulesCreated: 0, activityCreated: 0, ledger: { accountsCreated: 0, transactionsCreated: 0, transactionsReplaced: 0, transactionsUnchanged: 0, transactionsRemoved: 0 }, syncReset: 0 };
        },
        async verify() {
          log.push("verify");
          return verification;
        },
        async recordState() {
          log.push("recordState");
        },
      });
      log.push(result.commit ? "commit" : "rollback");
      return result.value;
    },
    async seal() {
      sealed = true;
      log.push("seal");
      return { activated: ["rs_1"], paused: ["rs_2"], stopped: ["rs_3"] };
    },
  };
  const receipts: ReceiptTarget = {
    async freeBytes() {
      return options.receipts?.freeBytes === undefined ? 1e12 : options.receipts.freeBytes;
    },
    async copy(jobs) {
      log.push(`copy:${jobs.length}`);
      return { attachments: jobs.length, copied: jobs.length, skipped: 0, linksCreated: 0, pointersSet: 0, bytesStored: 0, rejected: [], failed: [], ...options.receipts?.copy };
    },
    async verify() {
      log.push("verify-files");
      const ok = options.receipts?.v6Ok ?? true;
      return { code: "V-6", ok, detail: ok ? "bien" : "mal" };
    },
  };
  return { log, deps: { source, target, receipts, modulesFor: MODULES, fogarrVersion: "0.0.0-prueba", now: () => TEST_NOW } };
}

const args = ["--source", "mysql://lector:clave-secreta@host:3306/killbill", "--skip-uploads"];

describe("runImport (8.2 y 8.3)", () => {
  it("en simulación ejecuta carga y verificación y termina SIEMPRE en ROLLBACK", async () => {
    const { log, deps } = fakes(snapshotOf());
    const report = await runImport(parseImportOptions([...args, "--dry-run"]), deps);
    expect(log).toEqual(["read", "begin", "load", "verify", "rollback"]);
    expect(report).toMatchObject({ mode: "dry-run", committed: false, exitCode: EXIT.OK });
    expect(renderReportMarkdown(report)).toContain("SIMULACIÓN");
  });

  it("la importación real confirma y registra el estado", async () => {
    const { log, deps } = fakes(snapshotOf());
    const report = await runImport(parseImportOptions(args), deps);
    expect(log).toEqual(["read", "begin", "load", "verify", "recordState", "commit"]);
    expect(report).toMatchObject({ mode: "import", committed: true, exitCode: EXIT.OK });
  });

  it("RF-GAS-59 CA2 (contraseñas): el informe dice cuántas se han conservado y de quién, y no pide un enlace para quien ya tiene una", async () => {
    const kept = await runImport(parseImportOptions(args), fakes(snapshotOf(), { keptPasswords: ["u_bea", "u_hugo"] }).deps);
    expect(anomaly(kept, "A-PASSWORD-KEPT")).toMatchObject({ severity: "warning", count: 2, ids: ["u_bea", "u_hugo"] });
    expect(renderReportMarkdown(kept)).toContain("- Conservan su contraseña de fogarr: 2 (u_bea, u_hugo)");
    expect(consoleSummary(kept).join("\n")).toContain("A-PASSWORD-KEPT (2)");
    expect(kept.manualActions.join("\n")).not.toContain("reset-password");

    const none = await runImport(parseImportOptions(args), fakes(snapshotOf()).deps);
    expect(codes(none.anomalies)).not.toContain("A-PASSWORD-KEPT");
    expect(renderReportMarkdown(none)).toContain("- Conservan su contraseña de fogarr: 0");
    expect(none.manualActions.join("\n")).toContain("reset-password) para: u_hugo");
  });

  it("con bloqueantes no abre la transacción (código 1)", async () => {
    const data = edit("Split", (rows) => rows.map((row) => (row["id"] === "s_e_nocat_u_ana" ? { ...row, amount: 1 } : row)));
    const { log, deps } = fakes(snapshotOf(data));
    const report = await runImport(parseImportOptions(args), deps);
    expect(log).toEqual(["read"]);
    expect(report.exitCode).toBe(EXIT.BLOCKERS);
  });

  it("si la verificación falla revierte (código 2)", async () => {
    const { log, deps } = fakes(snapshotOf(), { verificationOk: false });
    const report = await runImport(parseImportOptions(args), deps);
    expect(log.at(-1)).toBe("rollback");
    expect(report).toMatchObject({ committed: false, exitCode: EXIT.VERIFICATION_FAILED });
  });

  it("una versión de killbill desconocida termina con el código 3", async () => {
    const { deps } = fakes(snapshotOf(), { readError: new UnknownSourceVersionError("20990101000000_futura") });
    expect((await runImport(parseImportOptions(args), deps)).exitCode).toBe(EXIT.CONFIG);
  });

  describe("fase 6 (apartado 6)", () => {
    const uploads = uploadsWithReceipts();
    afterAll(() => rmSync(uploads, { recursive: true, force: true }));
    const withUploads = ["--source", "mysql://x@h/k", "--uploads", uploads];

    it("RF-GAS-59 CA5: copia los tickets DESPUÉS del COMMIT, añade V-6 y termina en 0", async () => {
      const { log, deps } = fakes(snapshotOf());
      const report = await runImport(parseImportOptions(withUploads), deps);
      expect(log).toEqual(["read", "begin", "load", "verify", "recordState", "commit", "copy:3", "verify-files"]);
      expect(report.exitCode).toBe(EXIT.OK);
      expect(report.verification?.checks.map((check) => check.code)).toEqual(["V-1", "V-6"]);
      expect(report.files?.migrated).toBe(3);
      expect(report.pending.join(" ")).not.toContain("Fase 6");
      expect(renderReportMarkdown(report)).toContain("Fase 6: 3 adjuntos");
    });

    it("RF-GAS-59 CA3: lo que la canalización rechaza se informa como A-RECEIPT-TYPE y no impide terminar", async () => {
      const { deps } = fakes(snapshotOf(), { receipts: { copy: { copied: 2, rejected: [{ fileName: RECEIPT_BROKEN, householdId: "c_pareja", reason: "corrupt" }] } } });
      const report = await runImport(parseImportOptions(withUploads), deps);
      expect(report.exitCode).toBe(EXIT.OK);
      expect(anomaly(report, "A-RECEIPT-TYPE")?.ids).toEqual([RECEIPT_BROKEN]);
      expect(report.files?.unsupportedType).toBe(1);
    });

    it("un error al copiar o V-6 en rojo dejan la base importada y la fase incompleta (código 4)", async () => {
      const failed = fakes(snapshotOf(), { receipts: { copy: { copied: 2, failed: [{ fileName: RECEIPT_PNG, householdId: "c_pisokb", error: "Error (EACCES)" }] } } });
      const first = await runImport(parseImportOptions(withUploads), failed.deps);
      expect(first).toMatchObject({ committed: true, exitCode: EXIT.FILES_INCOMPLETE });
      expect(first.message).toContain("relanza");
      const v6 = fakes(snapshotOf(), { receipts: { v6Ok: false } });
      const second = await runImport(parseImportOptions(withUploads), v6.deps);
      expect(second).toMatchObject({ committed: true, exitCode: EXIT.FILES_INCOMPLETE });
      expect(second.verification?.checks.find((check) => check.code === "V-6")?.ok).toBe(false);
    });

    it("en simulación y con --skip-uploads no copia nada", async () => {
      const dry = fakes(snapshotOf());
      expect((await runImport(parseImportOptions([...withUploads, "--dry-run"]), dry.deps)).exitCode).toBe(EXIT.OK);
      expect(dry.log.some((entry) => entry.startsWith("copy"))).toBe(false);
      const skip = fakes(snapshotOf());
      expect((await runImport(parseImportOptions(args), skip.deps)).exitCode).toBe(EXIT.OK);
      expect(skip.log.some((entry) => entry.startsWith("copy"))).toBe(false);
    });

    it("sin 1,5 veces el espacio de los tickets en FOGARR_DATA_DIR no escribe nada (B-DISK-SPACE, código 1)", async () => {
      const { log, deps } = fakes(snapshotOf(), { receipts: { freeBytes: 10 } });
      const report = await runImport(parseImportOptions(withUploads), deps);
      expect(report.exitCode).toBe(EXIT.BLOCKERS);
      expect(codes(report.anomalies)).toContain("B-DISK-SPACE");
      expect(log).toEqual(["read"]);
    });
  });

  it("quien entró en un hogar por fogarr y ahora está también en killbill detiene la importación sin escribir (B-TARGET-MEMBER)", async () => {
    const { log, deps } = fakes(snapshotOf());
    const existingMembers = new Map([["c_pisokb|u_dani", "propio_de_fogarr"], ["c_pisokb|u_carl", "mp_carl"]]);
    const report = await runImport(parseImportOptions(args), { ...deps, target: { ...deps.target, facts: async () => facts({ existingMembers }) } });
    expect(report.exitCode).toBe(EXIT.BLOCKERS);
    expect(anomaly(report, "B-TARGET-MEMBER")).toMatchObject({ ids: ["mp_dani"], details: [{ household: "c_pisokb", fogarr: "propio_de_fogarr" }] });
    expect(log).toEqual(["read"]);
  });

  it("hogares ya importados sin el estado de la importación, o una categoría recreada en fogarr con la misma clave, detienen la importación sin escribir", async () => {
    const run = async (extra: Partial<TargetFacts>) => {
      const { log, deps } = fakes(snapshotOf());
      const report = await runImport(parseImportOptions(args), { ...deps, target: { ...deps.target, facts: async () => facts(extra) } });
      expect(log).toEqual(["read"]);
      return report;
    };
    expect(anomaly(await run({ existingHouseholds: new Set(["c_pisokb"]) }), "B-STATE-MISSING")?.ids).toEqual(["c_pisokb"]);
    expect(anomaly(await run({ existingCategories: new Map([["c_pisokb|limpieza", "propia"]]) }), "B-TARGET-CATEGORY")).toMatchObject({ ids: ["kc_clean"], details: [{ household: "c_pisokb", fogarr: "propia" }] });
  });

  it("una lista que en killbill está ahora en otro hogar detiene la importación sin escribir (B-LIST-MOVED)", async () => {
    const { log, deps } = fakes(snapshotOf());
    const report = await runImport(parseImportOptions(args), { ...deps, target: { ...deps.target, facts: async () => facts({ existingLists: new Map([["sl_compra", "p_u_ana"]]) }) } });
    expect(report.exitCode).toBe(EXIT.BLOCKERS);
    expect(anomaly(report, "B-LIST-MOVED")).toMatchObject({ ids: ["sl_compra"], details: [{ fogarr: "p_u_ana", killbill: "c_pisokb" }] });
    expect(log).toEqual(["read"]);
  });

  it("RF-GAS-59 CA2 (miembros y perfil): el informe dice qué se conserva, por ids, qué no se puede saber y quién sigue de propietario", async () => {
    const keptFields: KeptField[] = [
      { table: "core_member", id: "mp_dani", householdId: "c_pisokb", field: "status", known: true, fogarr: "REMOVED", killbill: "ACTIVE" },
      { table: "core_member", id: "mp_dani", householdId: "c_pisokb", field: "role", known: false, fogarr: "ADMIN", killbill: "MEMBER" },
      { table: "core_user", id: "u_bea", householdId: null, field: "name", known: true },
      { table: "core_user", id: "u_bea", householdId: null, field: "locale", known: true },
      { table: "core_user", id: "u_bea", householdId: null, field: "email", known: true },
    ];
    const report = await runImport(parseImportOptions(args), fakes(snapshotOf(), { keptFields, keptOwners: ["mp_carl"] }).deps);
    expect(anomaly(report, "A-MEMBER-KEPT")).toMatchObject({ count: 1, ids: ["mp_dani"], details: [{ field: "status", known: true }, { field: "role", known: false }] });
    expect(anomaly(report, "A-PROFILE-KEPT")).toMatchObject({ count: 1, ids: ["u_bea"] });
    expect(anomaly(report, "A-KEPT-UNSURE")).toMatchObject({ count: 1, ids: ["mp_dani"] });
    expect(anomaly(report, "A-OWNER-KEPT")).toMatchObject({ count: 1, ids: ["mp_carl"] });
    const markdown = renderReportMarkdown(report);
    expect(markdown).toContain("- Miembro mp_dani de c_pisokb: estado REMOVED, en killbill ACTIVE\n");
    expect(markdown).toContain("- Miembro mp_dani de c_pisokb: papel ADMIN, en killbill MEMBER (no se puede saber si se cambió en fogarr)");
    expect(markdown).toContain("- Perfil de u_bea: nombre de la cuenta, idioma, correo\n");
    expect(markdown).toContain("- Miembro mp_carl: es propietario");
    expect(report.manualActions.join("\n")).toMatch(/Decidir quién es propietario.*mp_carl[\s\S]*Revisar a mano.*mp_dani/);

    const none = await runImport(parseImportOptions(args), fakes(snapshotOf()).deps);
    expect(codes(none.anomalies).filter((code) => /-KEPT/.test(code))).toEqual([]);
    expect(renderReportMarkdown(none)).not.toContain("Se conserva lo de fogarr");
  });

  it("RF-NUC-28: un hogar a la espera de borrarse en fogarr se deja como está y lo demás se importa; si espera otro ajeno, ni se menciona", async () => {
    const { deps, log } = fakes(snapshotOf());
    const real = deps.target.facts.bind(deps.target);
    deps.target.facts = async () => ({ ...(await real()), closingHouseholds: ["c_pareja", "otro"] });
    const report = await runImport(parseImportOptions(args), deps);
    expect(report.exitCode).toBe(EXIT.OK);
    expect(log).toContain("commit");
    expect(anomaly(report, "A-HOUSEHOLD-REMOVAL")?.ids).toEqual(["c_pareja"]);
    expect(report.sourceCounts["Couple"]?.omitted).toEqual({ "hogar a la espera de borrarse en fogarr": 1 });
    expect(report.manualActions.join("\n")).toContain("c_pareja");
  });

  it("RF-GAS-59 CA6: --finalize importa, activa y sella, en ese orden; repetirlo no hace nada y ya no se importa (código 3)", async () => {
    const { log, deps } = fakes(snapshotOf());
    const report = await runImport(parseImportOptions(["--finalize", ...args]), deps);
    expect(report).toMatchObject({ exitCode: EXIT.OK, committed: true, cutover: { activated: ["rs_1"], paused: ["rs_2"], stopped: ["rs_3"] } });
    expect(report.manualActions.join("\n")).toContain("siguen en pausa en fogarr: rs_2");
    expect(report.manualActions.join("\n")).toContain("en fogarr seguían activos: rs_3");
    expect(consoleSummary(report).join("\n")).toContain("Cambio definitivo HECHO");
    expect(log.indexOf("seal")).toBeGreaterThan(log.indexOf("commit"));
    const done = [...log];
    const again = await runImport(parseImportOptions(["--finalize", ...args]), deps);
    expect(again).toMatchObject({ exitCode: EXIT.OK, committed: false, cutover: null });
    expect((await runImport(parseImportOptions(args), deps)).exitCode).toBe(EXIT.CONFIG);
    expect(log).toEqual(done);
  });

  it("RF-GAS-59 CA6: si la última importación no sale bien, --finalize no activa nada y lo dice", async () => {
    const { log, deps } = fakes(snapshotOf(), { verificationOk: false });
    const report = await runImport(parseImportOptions(["--finalize", ...args]), deps);
    expect(report).toMatchObject({ exitCode: EXIT.VERIFICATION_FAILED, cutover: null });
    expect(log).not.toContain("seal");
    expect(renderReportMarkdown(report)).toContain("Cambio definitivo SIN HACER");
  });

  it("RF-GAS-59 CA6 · RF-NUC-28: con un hogar a la espera de borrarse no hay cambio definitivo: si se recuperase, lo que falta no llegaría nunca", async () => {
    const { log, deps } = fakes(snapshotOf(), { facts: { closingHouseholds: ["c_pareja"] } });
    const report = await runImport(parseImportOptions(["--finalize", ...args]), deps);
    expect(report).toMatchObject({ exitCode: EXIT.BLOCKERS, cutover: null });
    expect(anomaly(report, "B-HOUSEHOLD-REMOVAL")?.ids).toEqual(["c_pareja"]);
    expect(report.manualActions.join("\n")).toContain("--skip-import");
    expect(log).not.toContain("commit");
  });

  it("RF-GAS-59 CA2: un gasto compartido en killbill después de importarlo detiene la importación solo si en fogarr tiene algo que no puede ir con él", async () => {
    for (const [tied, code, exitCode] of [[true, "B-EXPENSE-HOUSEHOLD", EXIT.BLOCKERS], [false, "A-EXPENSE-HOUSEHOLD", EXIT.OK]] as const) {
      const snapshot = snapshotOf();
      const shared = snapshot.expenses.find((row) => row.coupleId !== null)?.id as string;
      const { deps } = fakes(snapshot, { facts: { expenseHomes: new Map([[shared, { householdId: "p_u_ana", tied }]]) } });
      const report = await runImport(parseImportOptions(args), deps);
      expect([report.exitCode, anomaly(report, code)?.ids]).toEqual([exitCode, [shared]]);
    }
  });

  it("RF-GAS-59 CA6: --skip-import exige que ya se haya importado", async () => {
    const { log, deps } = fakes(snapshotOf());
    expect((await runImport(parseImportOptions(["--finalize", "--skip-import"]), deps)).exitCode).toBe(EXIT.CONFIG);
    expect(log).toEqual([]);
  });

  it("el informe y la consola no contienen correos, hashes ni la URL del origen", async () => {
    const { deps } = fakes(snapshotOf());
    const report = await runImport(parseImportOptions(args), deps);
    const text = [renderReportMarkdown(report), JSON.stringify(report), ...consoleSummary(report)].join("\n");
    expect(text).not.toMatch(/@example\.test/i);
    expect(text).not.toContain("$2b$");
    expect(text).not.toContain("clave-secreta");
    expect(renderReportMarkdown(report)).toContain("## 9. Lo que no se migra por decisión del usuario");
  });

  it("redact quita la URL y la clave de un mensaje de error", () => {
    expect(redact("fallo al conectar a mysql://lector:clave@host/kb (clave)", ["clave"])).toBe("fallo al conectar a mysql://*** (***)");
  });
});
