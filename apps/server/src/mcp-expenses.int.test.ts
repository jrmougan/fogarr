import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Balances, BudgetList, Category, Expense, ExpenseListOutput, ReceiptLineOutput, ReceiptScan, RecurringSeries, Settlement, SettlementList, Tag } from "@fogarr/module-expenses/domain/types";
import { configureOcr, loadEnv, toOcrEnv, type OcrEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Herramientas MCP de Gastos de extremo a extremo (docs/spec/02-gastos.md, RF-GAS-58 y apartado
// 5.6): el cliente del SDK contra el servidor de verdad y PostgreSQL REAL. El OCR es un servidor
// HTTP local configurado como proveedor `openai-compatible`: nunca se llama a uno real.

const ORIGIN = "https://fogarr.test";

type Args = Record<string, unknown>;

const TICKET = {
  store: "ULTRAMARINOS PACA",
  date: "2026-12-07",
  category: "food",
  items: [
    { description: "ANCHOAS", quantity: 2, unitPrice: 4.25, total: 8.5 },
    { description: "VERMUT", quantity: 1, unitPrice: 6.95, total: 6.95 },
    { description: "DTO SOCIO", quantity: 1, unitPrice: -1.2, total: -1.2 },
  ],
  total: 14.25,
};

/** Un hogar con algo de todo: lo que las herramientas leen, cambian o no deben tocar. */
interface Scene {
  householdId: string;
  ana: McpPerson; // OWNER
  luis: McpPerson; // MEMBER
  eva: McpPerson; // LIMITED
  categoryId: string;
  tagId: string;
  attachmentId: string;
  scanId: string;
  /** De Ana, con dos líneas de ticket. */
  expense: Expense;
  /** PENDING, de Luis a Ana. */
  settlement: Settlement;
  seriesId: string;
}

describe.skipIf(!integrationDatabaseAvailable())("herramientas MCP de Gastos (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let provider: Server;
  let providerHits = 0;
  let ocr: OcrEnv;
  let photo = "";
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-mcp-expenses-"));
  const mcp = createMcpHarness(() => app);

  let keyCounter = 0;
  const newKey = () => `clave-${(keyCounter += 1)}`;

  beforeAll(async () => {
    provider = createServer((request, response) => {
      request.resume().on("end", () => {
        providerHits += 1;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(TICKET) } }] }));
      });
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    photo = (await sharp({ create: { width: 320, height: 480, channels: 3, background: "#fafaf5" } }).jpeg().toBuffer()).toString("base64");

    database = await useFreshDatabase("fogarr_mcp_expenses");
    const env = loadEnv({
      DATABASE_URL: database.url,
      FOGARR_URL: ORIGIN,
      FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
      FOGARR_WORKER: "off",
      FOGARR_TRUST_PROXY: "true",
      FOGARR_DATA_DIR: dataDir,
      FOGARR_OCR_PROVIDER: "openai-compatible",
      FOGARR_OCR_BASE_URL: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
      FOGARR_OCR_API_KEY: "sk-prueba",
      FOGARR_OCR_MODEL: "modelo-de-prueba",
    });
    deps = await bootstrap(registry, env);
    ocr = toOcrEnv(env);
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });
  });

  beforeEach(async () => {
    configureOcr(ocr);
    // Cada llamada son varias peticiones: sin esto, una prueba larga agotaría el límite por clave.
    await integrationDb().deleteFrom("core_rate_limit").execute();
  });

  afterAll(async () => {
    provider?.closeAllConnections();
    await new Promise((resolve) => provider?.close(resolve));
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ---------------------------------------------------------------------------- utilidades

  /** La API REST con la misma clave: para preparar datos y releer por otro camino. */
  async function api<T>(key: string, method: string, url: string, body?: unknown): Promise<T> {
    const response = await app.request(`/api/v1/households/${url}`, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body === undefined || body instanceof FormData ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${text}`);
    return JSON.parse(text) as T;
  }

  const equal = (...people: McpPerson[]) => ({ strategy: "EQUAL", participants: people.map(({ memberId }) => ({ memberId })) });
  const splits = (expense: Expense) => Object.fromEntries(expense.splits.map((split) => [split.memberId, split.amountCents]));
  const balancesOf = async (who: McpPerson) => Object.fromEntries((await mcp.ok<Balances>(who.key, "expenses_get_balances", { householdId: who.householdId })).members.map((member) => [member.memberId, member.balanceCents]));

  async function scene(): Promise<Scene> {
    const ana = await mcp.household({ displayName: "Ana" });
    const { householdId } = ana;
    const luis = await mcp.join(householdId, "MEMBER", "Luis");
    const eva = await mcp.join(householdId, "LIMITED", "Eva");
    const { id: categoryId } = await api<Category>(ana.key, "POST", `${householdId}/expenses/categories`, { name: "Aperitivos", emoji: "🫒", icon: "Tag", hex: "#f87171" });
    const { id: tagId } = await api<Tag>(ana.key, "POST", `${householdId}/expenses/tags`, { name: "Navidad" });
    const form = new FormData();
    form.set("file", new File([Buffer.from(photo, "base64")], "ticket.jpg", { type: "image/jpeg" }));
    const { id: attachmentId } = await api<{ id: string }>(ana.key, "POST", `${householdId}/attachments`, form);
    const { id: scanId } = await api<ReceiptScan>(ana.key, "POST", `${householdId}/expenses/receipt-scans`, { attachmentId });
    const expense = await api<Expense>(ana.key, "POST", `${householdId}/expenses/expenses`, {
      description: "Cena",
      amountCents: 3000,
      date: "2026-12-01",
      categoryId,
      tagIds: [tagId],
      split: equal(ana, luis),
      receipt: { lines: [{ description: "Pulpo", unitPriceCents: 2000, totalCents: 2000, assigneeMemberIds: [luis.memberId] }, { description: "Vino", unitPriceCents: 1000, totalCents: 1000 }] },
    });
    const settlement = await api<Settlement>(luis.key, "POST", `${householdId}/expenses/settlements`, { toMemberId: ana.memberId, amountCents: 500 });
    // Nacida de un gasto que ya no está: no cuenta en saldos ni listados.
    const recurring = await api<Expense>(ana.key, "POST", `${householdId}/expenses/expenses`, { description: "Cuota", amountCents: 100, split: equal(ana), recurrence: { unit: "MONTH" } });
    await api(ana.key, "DELETE", `${householdId}/expenses/expenses/${recurring.id}`);
    return { householdId, ana, luis, eva, categoryId, tagId, attachmentId, scanId, expense, settlement, seriesId: recurring.seriesId ?? "" };
  }

  const WRITES = ["expenses_create_expense", "expenses_update_expense", "expenses_delete_expense", "expenses_create_settlement", "expenses_resolve_settlement", "expenses_scan_receipt", "expenses_set_recurring_status"];

  /** Argumentos válidos (para Ana) de CADA herramienta, sin `householdId`. */
  const argsFor = (s: Scene): Record<string, Args> => ({
    expenses_list_expenses: {},
    expenses_get_expense: { expenseId: s.expense.id },
    expenses_create_expense: { description: "Pan", amountCents: 250, idempotencyKey: newKey() },
    expenses_update_expense: { expenseId: s.expense.id, amountCents: 9999, idempotencyKey: newKey() },
    expenses_delete_expense: { expenseId: s.expense.id, idempotencyKey: newKey() },
    expenses_get_balances: {},
    expenses_create_settlement: { toMemberId: s.luis.memberId, amountCents: 100, idempotencyKey: newKey() },
    expenses_resolve_settlement: { settlementId: s.settlement.id, action: "confirm", idempotencyKey: newKey() },
    expenses_list_settlements: {},
    expenses_get_receipt_lines: { expenseId: s.expense.id },
    expenses_scan_receipt: { imageBase64: photo, mimeType: "image/jpeg", idempotencyKey: newKey() },
    expenses_list_budgets: {},
    expenses_list_categories: {},
    expenses_list_tags: {},
    expenses_list_recurring: {},
    expenses_set_recurring_status: { seriesId: s.seriesId, action: "pause", idempotencyKey: newKey() },
  });

  /** Recorre TODAS las herramientas registradas: una nueva sin argumentos en la tabla hace fallar la prueba. */
  async function forEveryTool(s: Scene, run: (name: string, args: Args) => Promise<void>) {
    const table = argsFor(s);
    const names = deps.mcpToolNames.filter((name) => name.startsWith("expenses_"));
    expect(Object.keys(table).sort()).toEqual([...names].sort());
    for (const name of names) await run(name, table[name] as Args);
  }

  /** Todo lo que una herramienta podría escribir en ese hogar, fila a fila. */
  async function stored(householdId: string) {
    const tables = [
      "expenses_expense",
      "expenses_split",
      "expenses_expense_tag",
      "expenses_receipt_line_item",
      "expenses_receipt_scan",
      "expenses_settlement",
      "expenses_ledger_transaction",
      "expenses_ledger_entry",
      "expenses_recurring_series",
      "core_attachment",
      "core_activity",
      "core_event_outbox",
      "core_notification",
      "core_idempotency_key",
    ] as const;
    const rows: Record<string, string[]> = {};
    for (const table of tables) {
      const found = (await integrationDb().selectFrom(table as "expenses_expense").selectAll().where("householdId", "=", householdId).execute()) as unknown[];
      rows[table] = found.map((row) => JSON.stringify(row)).sort();
    }
    return rows;
  }

  const count = async (table: "expenses_expense" | "expenses_settlement" | "expenses_receipt_scan" | "core_attachment", householdId: string) =>
    (await integrationDb().selectFrom(table as "expenses_expense").select("id").where("householdId", "=", householdId).execute()).length;

  // ---------------------------------------------------------------------------- cada herramienta

  it("RF-GAS-58 (CA1): del ticket al gasto: leer la foto, guardar con líneas asignadas, imagen y lectura, y releerlo", async () => {
    const s = await scene();
    const { householdId, ana, luis } = s;
    const before = await count("expenses_expense", householdId);
    const scan = await mcp.ok<{ scanId: string; attachmentId: string; status: string; store: string; totalCents: number; totalFormatted: string; lines: Array<{ description: string; quantity: string; unitPriceCents: number; totalCents: number }> }>(
      luis.key,
      "expenses_scan_receipt",
      // Partido en líneas, como lo da `base64`: los espacios no cuentan.
      { householdId, imageBase64: photo.replace(/(.{76})/g, "$1\n"), mimeType: "image/jpeg", idempotencyKey: newKey() },
    );
    expect(scan).toMatchObject({ status: "SUCCEEDED", store: "ULTRAMARINOS PACA", date: "2026-12-07", suggestedCategoryId: "sys_food", totalCents: 1425, mismatchCents: 0 });
    expect(scan.totalFormatted).toMatch(/^14,25\s€$/);
    expect(scan.lines).toHaveLength(3);
    // Leer no crea ningún gasto.
    expect(await count("expenses_expense", householdId)).toBe(before);

    const created = await mcp.ok<Expense>(luis.key, "expenses_create_expense", {
      householdId,
      description: "Ultramarinos",
      amountCents: 1425,
      date: "2026-12-07",
      categoryId: "sys_food",
      tagIds: [s.tagId],
      notes: "Para el sábado",
      split: { strategy: "ITEMIZED", participants: [{ memberId: ana.memberId }, { memberId: luis.memberId }] },
      receipt: {
        attachmentId: scan.attachmentId,
        scanId: scan.scanId,
        lines: [
          { description: "ANCHOAS", quantity: "2", unitPriceCents: 425, totalCents: 850, assigneeMemberIds: [ana.memberId] },
          { description: "VERMUT", unitPriceCents: 695, totalCents: 695, assigneeMemberIds: [luis.memberId] },
          { description: "DTO SOCIO", unitPriceCents: -120, totalCents: -120 },
        ],
      },
      idempotencyKey: newKey(),
    });
    expect(splits(created)).toEqual({ [ana.memberId]: 790, [luis.memberId]: 635 });

    const viaApi = await api<Expense>(ana.key, "GET", `${householdId}/expenses/expenses/${created.id}`);
    expect(viaApi).toMatchObject({ amountCents: 1425, categoryId: "sys_food", paidByMemberId: luis.memberId, createdByMemberId: luis.memberId, notes: "Para el sábado", splitStrategy: "ITEMIZED", receiptAttachmentId: scan.attachmentId, receiptLineCount: 3 });
    const { items } = await mcp.ok<{ items: ReceiptLineOutput[] }>(ana.key, "expenses_get_receipt_lines", { householdId, expenseId: created.id });
    expect(items.map((item) => [item.description, item.quantity, item.totalCents, item.assigneeMemberIds])).toEqual([
      ["ANCHOAS", "2", 850, [ana.memberId]],
      ["VERMUT", "1", 695, [luis.memberId]],
      ["DTO SOCIO", "1", -120, []],
    ]);
    const row = await integrationDb().selectFrom("expenses_receipt_scan").select("expenseId").where("id", "=", scan.scanId).executeTakeFirstOrThrow();
    expect(row.expenseId).toBe(created.id);
  });

  it("RF-GAS-58 (CA4): del ticket leído por el agente al gasto: líneas y datos del comercio, sin foto ni lectura; un segundo igual avisa y se guarda", async () => {
    const { householdId, ana } = await scene();
    const purchase = { merchantName: "Súper Ejemplo", merchantTaxId: "B00000000", receiptNumber: "42-1", purchaseTime: "18:42" };
    const args = { householdId, description: "Súper", amountCents: 1425, purchase, receipt: { lines: [{ description: "ANCHOAS", unitPriceCents: 1425, totalCents: 1425 }] } };
    const hits = providerHits;
    const created = await mcp.ok<Expense>(ana.key, "expenses_create_expense", { ...args, idempotencyKey: newKey() });
    expect(created).toMatchObject({ purchase: { ...purchase, merchantAddress: null }, possibleDuplicateId: null, receiptAttachmentId: null, receiptLineCount: 1 });
    expect(providerHits).toBe(hits);
    const again = await mcp.ok<Expense>(ana.key, "expenses_create_expense", { ...args, idempotencyKey: newKey() });
    expect(again.possibleDuplicateId).toBe(created.id);
    const edited = await mcp.ok<Expense>(ana.key, "expenses_update_expense", { householdId, expenseId: again.id, purchase: { receiptNumber: null } });
    expect(edited).toMatchObject({ purchase: { merchantName: "Súper Ejemplo", receiptNumber: null }, possibleDuplicateId: null });
    const { items } = await mcp.ok<{ items: Expense[] }>(ana.key, "expenses_list_expenses", { householdId, q: "42-1 ejemplo" });
    expect(items.map((item) => item.id)).toEqual([created.id]);
    expect((await mcp.callTool(ana.key, "expenses_create_expense", { ...args, purchase: { cardNumber: "1" }, idempotencyKey: newKey() })).code).toBe("VALIDATION_ERROR");
  });

  it("RF-GAS-58 (CA3): alta mínima, edición y borrado cambian el gasto y los saldos de verdad", async () => {
    const { householdId, ana, luis, eva } = await scene();
    const initial = await balancesOf(ana);
    const created = await mcp.ok<Expense & { amountFormatted: string }>(ana.key, "expenses_create_expense", { householdId, description: "Compra", amountCents: 1200, idempotencyKey: newKey() });
    // Valores por defecto del hogar: paga quien llama, categoría «Otros», entre los tres.
    expect(created).toMatchObject({ categoryId: "sys_other", paidByMemberId: ana.memberId, splitStrategy: "EQUAL" });
    expect(created.amountFormatted).toMatch(/^12,00\s€$/);
    expect(splits(created)).toEqual({ [ana.memberId]: 400, [luis.memberId]: 400, [eva.memberId]: 400 });

    const custom = await mcp.ok<Expense>(ana.key, "expenses_update_expense", {
      householdId,
      expenseId: created.id,
      expectedUpdatedAt: created.updatedAt,
      amountCents: 1000,
      notes: "Corregido",
      split: { strategy: "CUSTOM", participants: [{ memberId: ana.memberId, value: 250 }, { memberId: luis.memberId, value: 750 }] },
    });
    expect(splits(custom)).toEqual({ [ana.memberId]: 250, [luis.memberId]: 750 });
    const balances = await balancesOf(ana);
    expect(balances[luis.memberId]).toBe((initial[luis.memberId] ?? 0) - 750);
    expect(balances[ana.memberId]).toBe((initial[ana.memberId] ?? 0) + 750);

    const percent = await mcp.ok<Expense>(ana.key, "expenses_update_expense", { householdId, expenseId: created.id, notes: null, split: { strategy: "PERCENT", participants: [{ memberId: ana.memberId, value: 7500 }, { memberId: luis.memberId, value: 2500 }] } });
    expect(splits(percent)).toEqual({ [ana.memberId]: 750, [luis.memberId]: 250 });
    expect(percent.notes).toBeNull();
    const shares = await mcp.ok<Expense>(ana.key, "expenses_update_expense", { householdId, expenseId: created.id, split: { strategy: "SHARES", participants: [{ memberId: ana.memberId, value: 1 }, { memberId: luis.memberId, value: 4 }] } });
    expect(splits(shares)).toEqual({ [ana.memberId]: 200, [luis.memberId]: 800 });

    // Con la versión vieja no pisa el cambio.
    expect((await mcp.callTool(ana.key, "expenses_update_expense", { householdId, expenseId: created.id, expectedUpdatedAt: created.updatedAt, amountCents: 1 })).code).toBe("EXPENSE_CONFLICT");
    expect((await mcp.ok<Expense>(ana.key, "expenses_get_expense", { householdId, expenseId: created.id })).amountCents).toBe(1000);

    expect(await mcp.ok(ana.key, "expenses_delete_expense", { householdId, expenseId: created.id })).toEqual({ id: created.id });
    expect((await mcp.callTool(ana.key, "expenses_get_expense", { householdId, expenseId: created.id })).code).toBe("NOT_FOUND");
    expect(await balancesOf(ana)).toEqual(initial);
  });

  it("RF-GAS-58 (CA3): listar gastos con filtros naturales, resumen, pagos y paginación por cursor", async () => {
    const s = await scene();
    const { householdId, ana, luis } = s;
    for (const [index, description] of ["Café", "Té", "Agua"].entries()) {
      await mcp.ok(luis.key, "expenses_create_expense", { householdId, description, amountCents: 100 * (index + 1), date: `2026-11-0${index + 1}`, idempotencyKey: newKey() });
    }
    const list = async (args: Args) => {
      const page = await mcp.ok<ExpenseListOutput>(ana.key, "expenses_list_expenses", { householdId, ...args });
      return { ...page, names: page.items.map((item) => item.description) };
    };
    expect(await list({})).toMatchObject({ names: ["Cena", "Agua", "Té", "Café"], summary: { count: 4, totalCents: 3600 }, nextCursor: null });
    expect((await list({ q: "CAFE" })).names).toEqual(["Café"]);
    expect((await list({ categoryIds: [s.categoryId, "sys_food"] })).names).toEqual(["Cena"]);
    expect((await list({ tagIds: [s.tagId] })).names).toEqual(["Cena"]);
    expect((await list({ paidByMemberId: luis.memberId, from: "2026-11-02", to: "2026-11-03" })).names).toEqual(["Agua", "Té"]);
    expect((await list({ hasReceipt: true })).names).toEqual(["Cena"]);
    expect((await list({ hasReceipt: false })).names).toEqual(["Agua", "Té", "Café"]);
    expect((await list({ originModule: "vehicles" })).names).toEqual([]);
    expect((await list({})).settlements).toBeUndefined();
    expect((await list({ includeSettlements: true })).settlements?.map((item) => item.id)).toEqual([s.settlement.id]);

    const first = await list({ limit: 3 });
    expect(first.names).toEqual(["Cena", "Agua", "Té"]);
    const second = await list({ limit: 3, cursor: first.nextCursor });
    expect(second).toMatchObject({ names: ["Café"], nextCursor: null });
  });

  it("RF-GAS-58 (CA2): declarar un pago devuelve su id y con él se confirma, se rechaza o se cancela", async () => {
    const { householdId, ana, luis, settlement } = await scene();
    const before = await balancesOf(ana);
    const pay = (amountCents: number) => mcp.ok<Settlement>(luis.key, "expenses_create_settlement", { householdId, toMemberId: ana.memberId, amountCents, method: "BIZUM", note: "Cena", idempotencyKey: newKey() });
    const resolve = (who: McpPerson, args: Args) => mcp.callTool<Settlement>(who.key, "expenses_resolve_settlement", { householdId, ...args });

    const [a, b, c] = [await pay(700), await pay(300), await pay(200)];
    expect(a).toMatchObject({ status: "PENDING", fromMemberId: luis.memberId, toMemberId: ana.memberId, amountCents: 700, method: "BIZUM", note: "Cena" });
    expect(await balancesOf(ana)).toEqual(before);

    // Corregido entretanto: con la versión que se vio, no se confirma otro importe.
    const edited = await api<Settlement>(luis.key, "PATCH", `${householdId}/expenses/settlements/${a.id}`, { amountCents: 750 });
    expect((await resolve(ana, { settlementId: a.id, action: "confirm", expectedUpdatedAt: a.updatedAt })).code).toBe("SETTLEMENT_CONFLICT");
    expect(await balancesOf(ana)).toEqual(before);
    expect((await resolve(ana, { settlementId: a.id, action: "confirm", expectedUpdatedAt: edited.updatedAt })).data).toMatchObject({ id: a.id, status: "CONFIRMED", resolvedByMemberId: ana.memberId });
    expect((await resolve(ana, { settlementId: b.id, action: "reject", reason: "No ha llegado", expectedUpdatedAt: b.updatedAt })).data).toMatchObject({ status: "REJECTED", rejectionReason: "No ha llegado" });
    expect((await resolve(luis, { settlementId: c.id, action: "cancel" })).data).toMatchObject({ status: "CANCELLED" });
    expect((await balancesOf(ana))[luis.memberId]).toBe((before[luis.memberId] ?? 0) + 750);
    expect((await resolve(ana, { settlementId: a.id, action: "confirm" })).code).toBe("SETTLEMENT_NOT_PENDING");

    const list = async (args: Args) => (await mcp.ok<SettlementList>(ana.key, "expenses_list_settlements", { householdId, ...args })).items.map((item) => item.id).sort();
    expect(await list({})).toEqual([a.id, b.id, c.id, settlement.id].sort());
    expect(await list({ status: ["REJECTED", "CANCELLED"] })).toEqual([b.id, c.id].sort());
    const page = await mcp.ok<SettlementList>(ana.key, "expenses_list_settlements", { householdId, limit: 3 });
    expect((await mcp.ok<SettlementList>(ana.key, "expenses_list_settlements", { householdId, limit: 3, cursor: page.nextCursor })).items).toHaveLength(1);
  });

  it("RF-GAS-79 (MCP): un pago se enlaza con su gasto y el gasto dice cuánto se ha pagado", async () => {
    const { householdId, ana, luis } = await scene();
    const expense = await mcp.ok<Expense>(ana.key, "expenses_create_expense", {
      householdId,
      description: "Alquiler",
      amountCents: 1000,
      split: { strategy: "EQUAL", participants: [{ memberId: ana.memberId }, { memberId: luis.memberId }] },
      idempotencyKey: newKey(),
    });
    const paid = await mcp.ok<Settlement>(ana.key, "expenses_create_settlement", { householdId, fromMemberId: luis.memberId, toMemberId: ana.memberId, amountCents: 500, expenseId: expense.id, idempotencyKey: newKey() });
    expect(paid).toMatchObject({ status: "CONFIRMED", expense: { id: expense.id, description: "Alquiler" } });
    expect((await mcp.ok<Expense>(ana.key, "expenses_get_expense", { householdId, expenseId: expense.id })).payments).toMatchObject([{ memberId: luis.memberId, shareCents: 500, paidCents: 500, pendingCents: 0 }]);
  });

  it("RF-GAS-58: resolver un pago con un campo que no corresponde a la acción es un error de validación y no lo toca", async () => {
    const { householdId, ana, luis, settlement } = await scene();
    const before = await stored(householdId);
    for (const [who, args, field] of [
      [ana, { action: "confirm", reason: "vale" }, "reason"],
      [luis, { action: "cancel", reason: "vale" }, "reason"],
      [luis, { action: "cancel", expectedUpdatedAt: settlement.updatedAt }, "expectedUpdatedAt"],
    ] as const) {
      const reply = await mcp.callTool(who.key, "expenses_resolve_settlement", { householdId, settlementId: settlement.id, idempotencyKey: newKey(), ...args });
      expect(reply.data, field).toMatchObject({ error: { code: "VALIDATION_ERROR", data: { issues: [{ path: field }] } } });
    }
    expect(await stored(householdId)).toEqual(before);
  });

  it("RF-GAS-58 (CA3): saldos con plan, presupuestos, categorías, etiquetas y recurrentes coinciden con la API", async () => {
    const s = await scene();
    const { householdId, ana, luis } = s;
    const balances = await mcp.ok<Balances>(luis.key, "expenses_get_balances", { householdId });
    expect(balances.members.find((member) => member.memberId === luis.memberId)).toMatchObject({ balanceCents: -1500, pendingOutCents: 500, projectedCents: -1000 });
    expect(balances.myDebts).toMatchObject([{ fromMemberId: luis.memberId, toMemberId: ana.memberId, amountCents: 1000 }]);

    const today = await mcp.ok<Expense>(ana.key, "expenses_create_expense", { householdId, description: "Gimnasio", amountCents: 900, categoryId: s.categoryId, recurrence: { unit: "MONTH" }, idempotencyKey: newKey() });
    const recurring = await mcp.ok<{ items: RecurringSeries[] }>(ana.key, "expenses_list_recurring", { householdId });
    expect(recurring.items.filter((item) => item.id !== s.seriesId)).toMatchObject([{ id: today.seriesId, description: "Gimnasio", unit: "MONTH", every: 1, status: "ACTIVE" }]);
    await mcp.ok(ana.key, "expenses_update_expense", { householdId, expenseId: today.id, recurrence: null });
    expect((await mcp.ok<{ items: RecurringSeries[] }>(ana.key, "expenses_list_recurring", { householdId })).items.find((item) => item.id === today.seriesId)).toMatchObject({ status: "ENDED" });

    await api(ana.key, "PUT", `${householdId}/expenses/budgets/${s.categoryId}`, { amountCents: 100_000 });
    const month = today.date.slice(0, 7);
    const budgets = await mcp.ok<BudgetList>(ana.key, "expenses_list_budgets", { householdId });
    const viaApi = await api<BudgetList>(ana.key, "GET", `${householdId}/expenses/budgets`);
    expect(budgets).toMatchObject({ month, items: [{ budget: { categoryId: s.categoryId, amountCents: 100_000 }, spentCents: viaApi.items[0]?.spentCents }] });
    expect(budgets.items[0]?.spentCents).toBeGreaterThanOrEqual(900);
    expect((await mcp.ok<BudgetList>(ana.key, "expenses_list_budgets", { householdId, month: "2020-01" })).items).toEqual([]);

    const categories = (await mcp.ok<{ items: Category[] }>(ana.key, "expenses_list_categories", { householdId })).items;
    expect(categories.map((item) => item.name)).toEqual(expect.arrayContaining(["Aperitivos", "Comida"]));
    expect(categories).toEqual((await api<{ items: Category[] }>(ana.key, "GET", `${householdId}/expenses/categories`)).items);
    expect((await mcp.ok<{ items: Tag[] }>(ana.key, "expenses_list_tags", { householdId })).items).toMatchObject([{ id: s.tagId, name: "Navidad" }]);
  });

  // ---------------------------------------------------------------------------- aislamiento y permisos

  it("RF-GAS-58, RF-NUC-144 (hogar ajeno): TODAS responden lo mismo que con un hogar inexistente y no escriben nada, también con una clave limitada a otro hogar", async () => {
    const s = await scene();
    const other = await mcp.household();
    // Ana es miembro de los dos hogares, pero esta clave está limitada al otro.
    await integrationDb().insertInto("core_member").values({ id: `${s.ana.memberId}b`, householdId: other.householdId, userId: s.ana.userId, displayName: "Ana", role: "MEMBER" }).execute();
    const scoped = await mcp.createKey(s.ana.userId, { householdId: other.householdId });
    const before = [await stored(s.householdId), await stored(other.householdId)];
    const hits = providerHits;
    await forEveryTool(s, async (name, args) => {
      const missing = await mcp.callTool(s.ana.key, name, { ...args, householdId: "no-existe" });
      expect(missing.code, name).toBe("NOT_FOUND");
      expect(await mcp.callTool(other.key, name, { ...args, householdId: s.householdId }), name).toEqual(missing);
      expect(await mcp.callTool(scoped, name, { ...args, householdId: s.householdId }), name).toEqual(missing);
    });
    expect([await stored(s.householdId), await stored(other.householdId)]).toEqual(before);
    expect(providerHits).toBe(hits);
  });

  it("RF-GAS-58, RF-NUC-144 (módulo desactivado): TODAS responden MODULE_DISABLED y no escriben nada", async () => {
    const s = await scene();
    await mcp.setModule(s.householdId, "expenses", false);
    const before = await stored(s.householdId);
    await forEveryTool(s, async (name, args) => {
      expect((await mcp.callTool(s.ana.key, name, { ...args, householdId: s.householdId })).code, name).toBe("MODULE_DISABLED");
    });
    expect(await stored(s.householdId)).toEqual(before);
  });

  it("RF-GAS-58, RF-NUC-144 (sin acceso al módulo): TODAS responden FORBIDDEN y no escriben nada", async () => {
    const s = await scene();
    await integrationDb().insertInto("core_member_module_access").values({ householdId: s.householdId, memberId: s.luis.memberId, moduleId: "expenses", access: "NONE" }).execute();
    const before = await stored(s.householdId);
    await forEveryTool(s, async (name, args) => {
      expect((await mcp.callTool(s.luis.key, name, { ...args, householdId: s.householdId })).code, name).toBe("FORBIDDEN");
    });
    expect(await stored(s.householdId)).toEqual(before);
  });

  it("RF-GAS-58, RF-GAS-52 CA1: pausar y reanudar una serie; repetirlo no hace nada más y una terminada falla con su código", async () => {
    const { householdId, ana, seriesId } = await scene();
    const set = (action: string) => mcp.ok<RecurringSeries>(ana.key, "expenses_set_recurring_status", { householdId, seriesId, action });
    const [paused, again] = [await set("pause"), await set("pause")];
    expect(paused.status).toBe("PAUSED");
    expect(again).toEqual(paused);
    expect(await set("resume")).toMatchObject({ status: "ACTIVE", nextRunDate: paused.nextRunDate });
    expect((await mcp.callTool(ana.key, "expenses_set_recurring_status", { householdId, seriesId, action: "end" })).code).toBe("VALIDATION_ERROR");
    await api(ana.key, "POST", `${householdId}/expenses/recurring/${seriesId}/end`, {});
    for (const action of ["pause", "resume"]) expect((await mcp.callTool(ana.key, "expenses_set_recurring_status", { householdId, seriesId, action })).code).toBe("SERIES_ENDED");
  });

  it("RF-GAS-58 (permisos por rol): cada servicio niega lo que su rol no puede y no escribe nada", async () => {
    const s = await scene();
    const { householdId, ana, luis, eva } = s;
    const berta = await mcp.join(householdId, "MEMBER", "Berta");
    const guest = await mcp.join(householdId, "GUEST", "Gil");
    const own = await mcp.ok<Expense>(eva.key, "expenses_create_expense", { householdId, description: "Chicles", amountCents: 120, idempotencyKey: newKey() });
    const before = await stored(householdId);
    const cases: Array<[string, McpPerson, string, Args]> = [
      ["LIMITED edita un gasto ajeno", eva, "expenses_update_expense", { expenseId: s.expense.id, amountCents: 1 }],
      ["LIMITED borra un gasto ajeno", eva, "expenses_delete_expense", { expenseId: s.expense.id }],
      ["LIMITED crea un gasto recurrente", eva, "expenses_create_expense", { description: "Cuota", amountCents: 100, recurrence: { unit: "MONTH" }, idempotencyKey: newKey() }],
      ["LIMITED hace recurrente el suyo", eva, "expenses_update_expense", { expenseId: own.id, recurrence: { unit: "WEEK", every: 2 } }],
      ["MEMBER registra un pago entre terceros", luis, "expenses_create_settlement", { fromMemberId: eva.memberId, toMemberId: ana.memberId, amountCents: 100, idempotencyKey: newKey() }],
      ["quien paga confirma su propio pago", luis, "expenses_resolve_settlement", { settlementId: s.settlement.id, action: "confirm" }],
      ["quien paga rechaza su propio pago", luis, "expenses_resolve_settlement", { settlementId: s.settlement.id, action: "reject" }],
      ["un tercero cancela un pago", berta, "expenses_resolve_settlement", { settlementId: s.settlement.id, action: "cancel" }],
      ["LIMITED pausa una serie", eva, "expenses_set_recurring_status", { seriesId: s.seriesId, action: "pause" }],
      ["GUEST ve presupuestos", guest, "expenses_list_budgets", {}],
      ["GUEST ve recurrentes", guest, "expenses_list_recurring", {}],
    ];
    for (const [title, who, name, args] of cases) expect((await mcp.callTool(who.key, name, { householdId, ...args })).code, title).toBe("FORBIDDEN");
    expect(await stored(householdId)).toEqual(before);
    // Y lo que sí puede: el suyo.
    expect((await mcp.ok<Expense>(eva.key, "expenses_update_expense", { householdId, expenseId: own.id, amountCents: 150 })).amountCents).toBe(150);
  });

  it("RF-GAS-58, RF-GAS-09: en un hogar archivado las escrituras responden HOUSEHOLD_NOT_WRITABLE y las lecturas funcionan; «Saldando cuentas» solo admite pagos", async () => {
    const s = await scene();
    const { householdId } = s;
    await mcp.setStatus(householdId, "ARCHIVED");
    const before = await stored(householdId);
    await forEveryTool(s, async (name, args) => {
      expect((await mcp.callTool(s.ana.key, name, { ...args, householdId })).code, name).toBe(WRITES.includes(name) ? "HOUSEHOLD_NOT_WRITABLE" : null);
    });
    expect(await stored(householdId)).toEqual(before);

    await mcp.setStatus(householdId, "SETTLING");
    const args = argsFor(s);
    for (const name of ["expenses_create_expense", "expenses_update_expense", "expenses_delete_expense", "expenses_scan_receipt"]) {
      expect((await mcp.callTool(s.ana.key, name, { ...args[name], householdId })).code, name).toBe("HOUSEHOLD_NOT_WRITABLE");
    }
    expect(await stored(householdId)).toEqual(before);
    expect((await mcp.ok<Settlement>(s.ana.key, "expenses_resolve_settlement", { ...args["expenses_resolve_settlement"], householdId })).status).toBe("CONFIRMED");
  });

  it("RF-GAS-58 (aislamiento): un id de OTRO hogar dentro de los argumentos no encuentra ni toca nada en ninguno de los dos", async () => {
    const mine = await scene();
    const theirs = await scene();
    const { householdId, ana } = mine;
    const before = [await stored(householdId), await stored(theirs.householdId)];
    const base = () => ({ description: "Intruso", amountCents: 100, idempotencyKey: newKey() });
    const line = { description: "x", unitPriceCents: 100, totalCents: 100 };
    const cases: Array<[string, string, Args, string]> = [
      ["gasto", "expenses_get_expense", { expenseId: theirs.expense.id }, "NOT_FOUND"],
      ["gasto", "expenses_get_receipt_lines", { expenseId: theirs.expense.id }, "NOT_FOUND"],
      ["gasto", "expenses_update_expense", { expenseId: theirs.expense.id, amountCents: 1 }, "NOT_FOUND"],
      ["gasto", "expenses_delete_expense", { expenseId: theirs.expense.id }, "NOT_FOUND"],
      ["pago (confirmar)", "expenses_resolve_settlement", { settlementId: theirs.settlement.id, action: "confirm" }, "NOT_FOUND"],
      ["pago (rechazar)", "expenses_resolve_settlement", { settlementId: theirs.settlement.id, action: "reject" }, "NOT_FOUND"],
      ["pago (cancelar)", "expenses_resolve_settlement", { settlementId: theirs.settlement.id, action: "cancel" }, "NOT_FOUND"],
      ["receptor", "expenses_create_settlement", { toMemberId: theirs.luis.memberId, amountCents: 1, idempotencyKey: newKey() }, "SETTLEMENT_MEMBER_INVALID"],
      ["pagador de un pago", "expenses_create_settlement", { fromMemberId: theirs.luis.memberId, toMemberId: ana.memberId, amountCents: 1, idempotencyKey: newKey() }, "SETTLEMENT_MEMBER_INVALID"],
      ["adjunto", "expenses_create_expense", { ...base(), receipt: { attachmentId: theirs.attachmentId } }, "RECEIPT_ATTACHMENT_INVALID"],
      ["lectura", "expenses_create_expense", { ...base(), receipt: { scanId: theirs.scanId } }, "RECEIPT_SCAN_INVALID"],
      ["asignado", "expenses_create_expense", { ...base(), receipt: { lines: [{ ...line, assigneeMemberIds: [theirs.luis.memberId] }] } }, "RECEIPT_ASSIGNEE_INVALID"],
      ["categoría", "expenses_create_expense", { ...base(), categoryId: theirs.categoryId }, "INVALID_CATEGORY"],
      ["etiqueta", "expenses_create_expense", { ...base(), tagIds: [theirs.tagId] }, "INVALID_TAG"],
      ["pagador", "expenses_create_expense", { ...base(), paidByMemberId: theirs.ana.memberId }, "INVALID_PAYER"],
      ["participante", "expenses_create_expense", { ...base(), split: equal(theirs.luis) }, "SPLIT_MEMBER_INVALID"],
      ["adjunto al editar", "expenses_update_expense", { expenseId: mine.expense.id, receipt: { attachmentId: theirs.attachmentId } }, "RECEIPT_ATTACHMENT_INVALID"],
      ["lectura al editar", "expenses_update_expense", { expenseId: mine.expense.id, receipt: { scanId: theirs.scanId } }, "RECEIPT_SCAN_INVALID"],
      ["categoría al editar", "expenses_update_expense", { expenseId: mine.expense.id, categoryId: theirs.categoryId }, "INVALID_CATEGORY"],
      ["etiqueta al editar", "expenses_update_expense", { expenseId: mine.expense.id, tagIds: [theirs.tagId] }, "INVALID_TAG"],
      ["pagador al editar", "expenses_update_expense", { expenseId: mine.expense.id, paidByMemberId: theirs.ana.memberId }, "INVALID_PAYER"],
    ];
    for (const [title, name, args, code] of cases) expect((await mcp.callTool(ana.key, name, { householdId, ...args })).code, `${name}: ${title}`).toBe(code);
    for (const filter of [{ categoryIds: [theirs.categoryId] }, { tagIds: [theirs.tagId] }, { paidByMemberId: theirs.ana.memberId }, { cursor: theirs.expense.id }]) {
      expect((await mcp.ok<ExpenseListOutput>(ana.key, "expenses_list_expenses", { householdId, ...filter })).items, JSON.stringify(Object.keys(filter))).toEqual([]);
    }
    expect([await stored(householdId), await stored(theirs.householdId)]).toEqual(before);
  });

  // ---------------------------------------------------------------------------- reintentos

  it("RF-GAS-58, RF-NUC-144 (reintento): la misma clave con los mismos datos da el mismo resultado y UNA fila, también a la vez y tras perder la respuesta guardada; con otros datos, CONFLICT", async () => {
    const { householdId, ana, luis } = await scene();
    for (const [name, table, args, changed] of [
      ["expenses_create_expense", "expenses_expense", { description: "Pan", amountCents: 250, date: "2026-12-02" }, { amountCents: 251 }],
      ["expenses_create_settlement", "expenses_settlement", { toMemberId: luis.memberId, amountCents: 250, date: "2026-12-02" }, { amountCents: 251 }],
    ] as const) {
      const before = await count(table, householdId);
      const call = { householdId, ...args, idempotencyKey: newKey() };
      const replies = await Promise.all(Array.from({ length: 5 }, () => mcp.callTool<{ id: string }>(ana.key, name, call)));
      for (const reply of replies) expect(reply, name).toEqual(replies[0]);
      expect(replies[0]?.isError, name).toBe(false);
      expect(await mcp.callTool(ana.key, name, call), name).toEqual(replies[0]);
      expect(await count(table, householdId), name).toBe(before + 1);

      const conflict = await mcp.callTool(ana.key, name, { ...call, ...changed });
      expect(conflict.code, name).toBe("CONFLICT");

      // El proceso muere tras guardar el alta y antes de guardar la respuesta.
      const lost = await integrationDb().deleteFrom("core_idempotency_key").where("householdId", "=", householdId).where("key", "=", call.idempotencyKey).executeTakeFirst();
      expect(lost.numDeletedRows, name).toBe(1n);
      expect((await mcp.ok<{ id: string }>(ana.key, name, call)).id, name).toBe(replies[0]?.data.id);
      expect(await count(table, householdId), name).toBe(before + 1);
      // La clave es de quien la usó: a otra persona no se le da la respuesta de Ana.
      expect((await mcp.callTool(luis.key, name, call)).code, name).toBe("CONFLICT");
      expect(await count(table, householdId), name).toBe(before + 1);
    }
    const missingKey = await mcp.callTool(ana.key, "expenses_create_expense", { householdId, description: "Pan", amountCents: 250 });
    expect(missingKey.data).toMatchObject({ error: { code: "VALIDATION_ERROR", data: { issues: [{ path: "idempotencyKey" }] } } });
  });

  it("RF-GAS-58, RF-NUC-144 (reintento): editar, borrar, resolver y leer un ticket con la misma clave no repiten el efecto", async () => {
    const s = await scene();
    const { householdId, ana } = s;
    const args = argsFor(s);
    const hits = providerHits;
    const attachments = await count("core_attachment", householdId);
    for (const name of ["expenses_update_expense", "expenses_delete_expense", "expenses_resolve_settlement", "expenses_scan_receipt"]) {
      const first = await mcp.ok(ana.key, name, { ...args[name], householdId });
      const after = await stored(householdId);
      expect(await mcp.ok(ana.key, name, { ...args[name], householdId }), name).toEqual(first);
      expect(await stored(householdId), name).toEqual(after);
    }
    expect(providerHits).toBe(hits + 1);
    expect(await count("core_attachment", householdId)).toBe(attachments + 1);
  });

  it("RF-NUC-148 (actividad): lo que hace un agente queda anotado como «api» y a nombre de la persona de la clave", async () => {
    const { householdId, ana, luis } = await scene();
    const last = await integrationDb().selectFrom("core_activity").select("id").where("householdId", "=", householdId).execute();
    const expense = await mcp.ok<Expense>(luis.key, "expenses_create_expense", { householdId, description: "Pan", amountCents: 250, idempotencyKey: newKey() });
    await mcp.ok(luis.key, "expenses_update_expense", { householdId, expenseId: expense.id, amountCents: 300 });
    await mcp.ok(luis.key, "expenses_delete_expense", { householdId, expenseId: expense.id });
    const payment = await mcp.ok<Settlement>(luis.key, "expenses_create_settlement", { householdId, toMemberId: ana.memberId, amountCents: 100, idempotencyKey: newKey() });
    await mcp.ok(ana.key, "expenses_resolve_settlement", { householdId, settlementId: payment.id, action: "confirm" });
    const rows = await integrationDb()
      .selectFrom("core_activity")
      .select(["event", "actorKind", "actorMemberId", "refId"])
      .where("householdId", "=", householdId)
      .where("id", "not in", last.map((row) => row.id))
      .execute();
    const byEvent = (a: { event: string }, b: { event: string }) => a.event.localeCompare(b.event);
    expect([...rows].sort(byEvent)).toEqual(
      [
        { event: "expenses.expense.created", actorKind: "api", actorMemberId: luis.memberId, refId: expense.id },
        { event: "expenses.expense.updated", actorKind: "api", actorMemberId: luis.memberId, refId: expense.id },
        { event: "expenses.expense.deleted", actorKind: "api", actorMemberId: luis.memberId, refId: expense.id },
        { event: "expenses.settlement.requested", actorKind: "api", actorMemberId: luis.memberId, refId: payment.id },
        { event: "expenses.settlement.confirmed", actorKind: "api", actorMemberId: ana.memberId, refId: payment.id },
      ].sort(byEvent),
    );
  });

  // ---------------------------------------------------------------------------- entrada no válida

  it("RF-GAS-58 (entrada): decimales, claves inventadas a cualquier nivel y formatos mal escritos son VALIDATION_ERROR y no escriben nada", async () => {
    const s = await scene();
    const { householdId, ana } = s;
    const before = await stored(householdId);
    const pan = { description: "Pan", amountCents: 250 };
    const cases: Array<[string, string, Args]> = [
      ["decimales", "expenses_create_expense", { description: "Pan", amountCents: 12.5 }],
      ["importe como texto", "expenses_create_expense", { description: "Pan", amountCents: "1250" }],
      ["cero", "expenses_create_expense", { description: "Pan", amountCents: 0 }],
      ["amount", "expenses_create_expense", { ...pan, amount: 2.5 }],
      ["amount sin amountCents", "expenses_create_expense", { description: "Pan", amount: 2.5 }],
      ["id de cliente", "expenses_create_expense", { ...pan, id: "tz4a98xxat96iws9zmbrgj3a" }],
      ["fecha", "expenses_create_expense", { ...pan, date: "07/12/2026" }],
      ["clave en split", "expenses_create_expense", { ...pan, split: { ...equal(ana), members: [] } }],
      ["clave en un participante", "expenses_create_expense", { ...pan, split: { strategy: "CUSTOM", participants: [{ memberId: ana.memberId, value: 250, amount: 2.5 }] } }],
      ["decimales en el reparto", "expenses_create_expense", { ...pan, split: { strategy: "CUSTOM", participants: [{ memberId: ana.memberId, value: 2.5 }] } }],
      ["clave en receipt", "expenses_create_expense", { ...pan, receipt: { attachment: s.attachmentId } }],
      ["clave en una línea", "expenses_create_expense", { ...pan, receipt: { lines: [{ description: "x", unitPriceCents: 250, totalCents: 250, assignees: [ana.memberId] }] } }],
      ["decimales en una línea", "expenses_create_expense", { ...pan, receipt: { lines: [{ description: "x", unitPriceCents: 2.5, totalCents: 250 }] } }],
      ["clave en recurrence", "expenses_create_expense", { ...pan, recurrence: { unit: "MONTH", interval: 2 } }],
      ["decimales al editar", "expenses_update_expense", { expenseId: s.expense.id, amountCents: 12.5 }],
      ["amount al editar", "expenses_update_expense", { expenseId: s.expense.id, amount: 12.5 }],
      ["clave en receipt al editar", "expenses_update_expense", { expenseId: s.expense.id, receipt: { line: [] } }],
      ["decimales en un pago", "expenses_create_settlement", { toMemberId: s.luis.memberId, amountCents: 12.5 }],
      ["amount en un pago", "expenses_create_settlement", { toMemberId: s.luis.memberId, amountCents: 100, amount: 1 }],
      ["acción", "expenses_resolve_settlement", { settlementId: s.settlement.id, action: "void" }],
      ["filtro", "expenses_list_expenses", { hasReceipt: "true" }],
      ["mes", "expenses_list_budgets", { month: "diciembre" }],
    ];
    for (const [title, name, args] of cases) {
      const reply = await mcp.callTool(ana.key, name, { householdId, ...args, ...(WRITES.includes(name) ? { idempotencyKey: newKey() } : {}) });
      expect(reply.code, `${name}: ${title}`).toBe("VALIDATION_ERROR");
    }
    expect(await stored(householdId)).toEqual(before);
  });

  it("RF-GAS-58, RF-GAS-31: sin OCR configurado, con base64 no válido o con algo que no es una imagen, la lectura falla sin dejar adjuntos ni llamar al proveedor", async () => {
    const s = await scene();
    const { householdId, ana } = s;
    const before = await stored(householdId);
    const hits = providerHits;
    const scan = (imageBase64: string, mimeType = "image/jpeg") => mcp.callTool(ana.key, "expenses_scan_receipt", { householdId, imageBase64, mimeType, idempotencyKey: newKey() });
    for (const bad of ["", "   ", "esto no es base64", `data:image/jpeg;base64,${photo}`, photo.slice(0, -1), `${photo.slice(0, 40)}=${photo.slice(41)}`]) {
      expect((await scan(bad)).code, bad.slice(0, 30)).toBe("VALIDATION_ERROR");
    }
    expect((await scan(photo, "application/pdf")).code).toBe("VALIDATION_ERROR");
    expect((await scan(Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n").toString("base64"))).code).toBe("UNSUPPORTED_FILE_TYPE");
    configureOcr({ ...ocr, providers: [] });
    const off = await scan(photo);
    expect(off.data).toEqual({ error: { code: "OCR_NOT_CONFIGURED", message: "La lectura de tickets no está configurada en este servidor" } });
    expect(await stored(householdId)).toEqual(before);
    expect(providerHits).toBe(hits);
  });

  it("RF-GAS-58, RF-GAS-31: con la cuota de lecturas agotada, repetir la misma petición no acumula adjuntos", async () => {
    const { householdId, ana } = await scene();
    const live = async () => (await integrationDb().selectFrom("core_attachment").select("id").where("householdId", "=", householdId).where("deletedAt", "is", null).execute()).length;
    const before = await live();
    configureOcr({ ...ocr, userLimit: { ...ocr.userLimit, limit: 0 } });
    const idempotencyKey = newKey();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect((await mcp.callTool(ana.key, "expenses_scan_receipt", { householdId, imageBase64: photo, mimeType: "image/jpeg", idempotencyKey })).code).toBe("RATE_LIMITED");
      expect(await live()).toBe(before);
    }
  });

  it("RF-GAS-58 (descripción): cada campo se describe, también los anidados, ningún objeto admite claves de más y cada herramienta declara si escribe, borra o sale de la instancia", async () => {
    const ana = await mcp.household();
    const client = await mcp.connect(ana.key);
    const tools = (await client.listTools()).tools.filter((tool) => tool.name.startsWith("expenses_"));
    await client.close();
    type Schema = { type?: string; description?: string; properties?: Record<string, Schema>; additionalProperties?: unknown; items?: Schema; anyOf?: Schema[] };
    const visit = (schema: Schema, at: string) => {
      if (schema.type === "object") expect(schema.additionalProperties, at).toBe(false);
      for (const [key, value] of Object.entries(schema.properties ?? {})) {
        expect(value.description, `${at}.${key}`).toBeTruthy();
        visit(value, `${at}.${key}`);
      }
      if (schema.items) visit(schema.items, `${at}[]`);
      for (const option of schema.anyOf ?? []) visit(option, at);
    };
    for (const tool of tools) visit(tool.inputSchema as Schema, tool.name);
    const withHint = (hint: "readOnlyHint" | "destructiveHint" | "openWorldHint") => tools.filter((tool) => tool.annotations?.[hint]).map((tool) => tool.name);
    expect(tools.map((tool) => tool.name).filter((name) => !withHint("readOnlyHint").includes(name)).sort()).toEqual([...WRITES].sort());
    expect(withHint("destructiveHint")).toEqual(["expenses_delete_expense", "expenses_resolve_settlement"]);
    expect(withHint("openWorldHint")).toEqual(["expenses_scan_receipt"]);
    expect(tools.find((tool) => tool.name === "expenses_scan_receipt")?.inputSchema.properties).toMatchObject({ imageBase64: { type: "string" } });
  });

  it("RF-NUC-147: cada herramienta registrada de Gastos se ha ejecutado de verdad en este fichero", () => {
    const tools = deps.mcpToolNames.filter((name) => name.startsWith("expenses_"));
    expect(tools).toHaveLength(16);
    expect(tools.filter((name) => !mcp.succeeded.has(name))).toEqual([]);
  });
});
