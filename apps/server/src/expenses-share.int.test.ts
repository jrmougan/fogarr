import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { Expense, ExpenseShareOutput, RecurringSeries, Settlement } from "@fogarr/module-expenses/domain/types";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, withFailingInserts, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { proposeClosingPayments } from "@/modules/expenses/server/closing.service";
import { materializeHousehold } from "@/modules/expenses/server/recurring.service";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";

// Pasar un gasto personal a un hogar compartido (docs/spec/02-gastos.md, RF-GAS-08) contra PostgreSQL y
// disco REALES. Ana tiene su hogar personal y es miembro de una casa con Bea.

const TZ = "Europe/Madrid";

interface Reply<T> {
  status: number;
  json: T & { code?: string; data?: Record<string, unknown> };
  text: string;
}
type Page<T> = { items: T[] };

describe.skipIf(!integrationDatabaseAvailable())("gastos: pasar a un hogar compartido (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let photo: Buffer;
  const mcp = createMcpHarness(() => app);
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-share-"));

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_share");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });
    photo = await sharp({ create: { width: 60, height: 40, channels: 3, background: "#aa3355" } }).jpeg().toBuffer();
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function api<T = Record<string, unknown>>(who: McpPerson, method: string, url: string, body?: unknown): Promise<Reply<T>> {
    const form = body instanceof FormData;
    const response = await app.request(`/api/v1/households/${who.householdId}${url}`, {
      method,
      headers: { authorization: `Bearer ${who.key}`, ...(body === undefined || form ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, text, json: (text ? JSON.parse(text) : {}) as Reply<T>["json"] };
  }
  async function ok<T = Record<string, unknown>>(who: McpPerson, method: string, url: string, body?: unknown): Promise<T> {
    const reply = await api<T>(who, method, url, body);
    expect(reply.status, reply.text).toBeLessThan(300);
    return reply.json;
  }

  /** La misma persona en otro hogar que ya existe. */
  async function alsoIn(who: McpPerson, householdId: string, role: MemberRole = "MEMBER"): Promise<McpPerson> {
    const memberId = createId();
    await integrationDb().insertInto("core_member").values({ id: memberId, householdId, userId: who.userId, displayName: "Ana", role, joinedAt: new Date(Date.UTC(2031, 0, 1)) }).execute();
    return { ...who, memberId, householdId };
  }

  interface Scene {
    /** Ana en su hogar personal. */
    mine: McpPerson;
    /** Ana en la casa. */
    ana: McpPerson;
    /** Bea, `OWNER` de la casa. */
    bea: McpPerson;
  }
  async function scene(role: MemberRole = "MEMBER", modules: readonly string[] = ["expenses"]): Promise<Scene> {
    const mine = await mcp.household({ name: "Personal de Ana", modules });
    await integrationDb().updateTable("core_household").set({ type: "PERSONAL" }).where("id", "=", mine.householdId).execute();
    const bea = await mcp.household({ name: "Casa", modules, displayName: "Bea" });
    return { mine, bea, ana: await alsoIn(mine, bea.householdId, role) };
  }

  const today = () => todayIn(TZ, new Date());
  const daysAgo = (days: number) => addToPlainDate(today(), { days: -days });
  const newExpense = (who: McpPerson, over: Record<string, unknown> = {}) => ok<Expense>(who, "POST", "/expenses/expenses", { description: "Compra", amountCents: 1001, ...over });
  const getExpense = (who: McpPerson, id: string) => api<Expense>(who, "GET", `/expenses/expenses/${id}`);
  const share = (who: McpPerson, id: string, target: McpPerson | string, over: Record<string, unknown> = {}) =>
    api<ExpenseShareOutput>(who, "POST", `/expenses/expenses/${id}/share`, { targetHouseholdId: typeof target === "string" ? target : target.householdId, ...over });
  async function shared(who: McpPerson, id: string, target: McpPerson, over: Record<string, unknown> = {}): Promise<ExpenseShareOutput> {
    const reply = await share(who, id, target, over);
    expect(reply.status, reply.text).toBe(200);
    return reply.json;
  }
  const countIn = async (who: McpPerson) => (await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", who.householdId).execute()).length;
  const categoryId = async (who: McpPerson, key: string) => (await ok<Page<{ id: string; key: string }>>(who, "GET", "/expenses/categories")).items.find((item) => item.key === key)?.id as string;
  const filesOf = (who: McpPerson) => {
    try {
      return readdirSync(path.join(dataDir, "attachments", who.householdId), { recursive: true }).map(String).filter((name) => /\.\w+$/.test(name));
    } catch {
      return [];
    }
  };
  async function upload(who: McpPerson, name = "ticket.jpg"): Promise<string> {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(photo)], name, { type: "image/jpeg" }));
    return (await ok<{ id: string }>(who, "POST", "/attachments", form)).id;
  }
  const line = (description: string, totalCents: number, assigneeMemberIds: string[] = []) => ({ description, unitPriceCents: totalCents, totalCents, assigneeMemberIds });

  async function assertLedgers(...people: McpPerson[]): Promise<void> {
    for (const who of people) {
      expect(await verifyHouseholdLedger(integrationDb(), who.householdId)).toEqual([]);
      const view = await ok<{ members: Array<{ balanceCents: number; projectedCents: number }> }>(who, "GET", "/expenses/balances");
      expect(view.members.reduce((sum, row) => sum + row.balanceCents, 0)).toBe(0);
      expect(view.members.reduce((sum, row) => sum + row.projectedCents, 0)).toBe(0);
    }
  }
  /** Nada ha cambiado en ningún hogar: el gasto sigue siendo personal y no hay rastros. */
  async function assertUntouched(s: Scene, id: string, before = 0): Promise<void> {
    expect((await getExpense(s.mine, id)).status).toBe(200);
    expect(await countIn(s.bea)).toBe(before);
    for (const table of ["expenses_shared_expense", "expenses_import_tombstone"] as const) {
      expect(await integrationDb().selectFrom(table).select("id").where("householdId", "in", [s.mine.householdId, s.bea.householdId]).execute()).toEqual([]);
    }
    expect(await integrationDb().selectFrom("core_attachment").select("id").where("householdId", "=", s.bea.householdId).execute()).toEqual([]);
    expect(filesOf(s.bea)).toEqual([]);
    expect(await integrationDb().selectFrom("core_activity").select("id").where("householdId", "=", s.bea.householdId).where("event", "like", "expenses.%").execute()).toEqual([]);
  }

  it("RF-GAS-08 CA1, CA2, CA3: conserva importe, fecha, descripción, notas y líneas (sin asignados); paga quien lo pasa y se reparte como en el destino", async () => {
    const s = await scene();
    const date = daysAgo(800);
    const own = await newExpense(s.mine, {
      description: "Cena",
      date,
      notes: "Con postre",
      purchase: { merchantName: "Casa Paca", receiptNumber: "42" },
      categoryId: await categoryId(s.mine, "food"),
      split: { strategy: "ITEMIZED", participants: [{ memberId: s.mine.memberId }] },
      receipt: { lines: [line("Pan", 400, [s.mine.memberId]), line("Vino", 601)] },
    });
    const result = await shared(s.mine, own.id, s.ana);
    expect(result).toMatchObject({ householdId: s.ana.householdId, discardedTags: [] });
    expect(result.expense).toMatchObject({ description: "Cena", date, notes: "Con postre", purchase: { merchantName: "Casa Paca", merchantAddress: null, merchantTaxId: null, receiptNumber: "42", purchaseTime: null }, amountCents: 1001, paidByMemberId: s.ana.memberId, createdByMemberId: s.ana.memberId, splitStrategy: "EQUAL", origin: null, seriesId: null });
    expect(result.expense.id).not.toBe(own.id);
    expect(result.expense.categoryId).toBe(await categoryId(s.ana, "food"));
    expect(result.expense.splits.map((split) => split.amountCents).sort()).toEqual([500, 501]);
    expect(result.expense.receiptLines).toMatchObject([
      { description: "Pan", totalCents: 400, assigneeMemberIds: [] },
      { description: "Vino", totalCents: 601, assigneeMemberIds: [] },
    ]);
    expect((await getExpense(s.mine, own.id)).status).toBe(404);
    await assertLedgers(s.mine, s.ana);
  });

  it("RF-GAS-08 CA1: la fecha se conserva aunque en el destino sea aún futura por su zona horaria", async () => {
    const s = await scene();
    await integrationDb().updateTable("core_household").set({ timezone: "Pacific/Kiritimati" }).where("id", "=", s.mine.householdId).execute();
    await integrationDb().updateTable("core_household").set({ timezone: "Pacific/Pago_Pago" }).where("id", "=", s.bea.householdId).execute();
    const date = addToPlainDate(todayIn("Pacific/Kiritimati", new Date()), { days: 1 });
    const own = await newExpense(s.mine, { date });
    expect((await shared(s.mine, own.id, s.ana)).expense.date).toBe(date);
  });

  it("RF-GAS-08 CA2, RF-GAS-19 CA1: se eligen reparto y pagador, y lo de un menor se carga a sus tutores del destino", async () => {
    const s = await scene();
    const child = createId();
    await integrationDb().insertInto("core_member").values({ id: child, householdId: s.bea.householdId, displayName: "Nico", role: "LIMITED" }).execute();
    await ok(s.bea, "PUT", `/expenses/member-profiles/${child}/guardians`, { guardianMemberIds: [s.bea.memberId, s.ana.memberId] });
    const own = await newExpense(s.mine, { amountCents: 1000 });
    const { expense } = await shared(s.mine, own.id, s.ana, { paidByMemberId: s.bea.memberId, split: { strategy: "EXCLUSIVE", participants: [{ memberId: child }] } });
    expect(expense).toMatchObject({ paidByMemberId: s.bea.memberId, splits: [{ memberId: child, amountCents: 1000 }] });
    expect(expense.splits[0]?.chargedTo?.map((charge) => charge.amountCents)).toEqual([500, 500]);
    await assertLedgers(s.mine, s.ana);
  });

  it("RF-GAS-08 CA3: una categoría que no existe allí pide elegir sin nombrarla; las etiquetas van por nombre y las que faltan se dicen", async () => {
    const s = await scene();
    const secret = await ok<{ id: string }>(s.mine, "POST", "/expenses/categories", { name: "Regalos secretos", emoji: "🎁", icon: "Gift", hex: "#f87171" });
    const tags = [];
    for (const name of ["Viaje", "Privada"]) tags.push((await ok<{ id: string }>(s.mine, "POST", "/expenses/tags", { name })).id);
    const theirs = await ok<{ id: string }>(s.bea, "POST", "/expenses/tags", { name: "VIAJE" });
    const own = await newExpense(s.mine, { categoryId: secret.id, tagIds: tags });
    const refused = await share(s.mine, own.id, s.ana);
    expect(refused).toMatchObject({ status: 422, json: { code: "CATEGORY_REQUIRED" } });
    expect(refused.text).not.toContain("ecretos");
    await assertUntouched(s, own.id);
    expect((await share(s.mine, own.id, s.ana, { categoryId: secret.id })).json.code).toBe("INVALID_CATEGORY");
    const result = await shared(s.mine, own.id, s.ana, { categoryId: await categoryId(s.ana, "other") });
    expect(result.discardedTags).toEqual(["Privada"]);
    expect(result.expense.tags.map((tag) => tag.id)).toEqual([theirs.id]);
  });

  it("RF-GAS-08 CA4: repetirlo responde 409 con dónde está, también si el destino ya no admite gastos; un gasto compartido no vuelve a personal", async () => {
    const s = await scene();
    const own = await newExpense(s.mine);
    const { expense } = await shared(s.mine, own.id, s.ana);
    const where = { status: 409, json: { code: "EXPENSE_ALREADY_SHARED", data: { targetHouseholdId: s.ana.householdId, expenseId: expense.id } } };
    expect(await share(s.mine, own.id, s.ana)).toMatchObject(where);
    await mcp.setStatus(s.bea.householdId, "SETTLING");
    expect(await share(s.mine, own.id, s.ana)).toMatchObject(where);
    await mcp.setStatus(s.bea.householdId, "ACTIVE");
    expect((await share(s.ana, expense.id, s.mine)).json.code).toBe("SHARE_TARGET_INVALID");
    expect((await share(s.mine, createId(), s.ana)).status).toBe(404);
    expect(await countIn(s.bea)).toBe(1);
  });

  it("RF-GAS-08 CA4 (a la vez): de varias peticiones simultáneas una lo pasa y las demás reciben el 409", async () => {
    const s = await scene();
    const own = await newExpense(s.mine);
    const replies = await Promise.all([1, 2, 3, 4].map(() => share(s.mine, own.id, s.ana)));
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409, 409, 409]);
    const expenseId = replies.find((reply) => reply.status === 200)?.json.expense.id;
    for (const reply of replies.filter((item) => item.status === 409)) expect(reply.json).toMatchObject({ code: "EXPENSE_ALREADY_SHARED", data: { expenseId } });
    expect(await countIn(s.bea)).toBe(1);
    await assertLedgers(s.mine, s.ana);
  });

  it("RF-GAS-08 (a la vez): pasar varios gastos al mismo hogar y con ticket no se interbloquea", async () => {
    const s = await scene();
    await integrationDb().updateTable("core_household").set({ attachmentQuotaMb: 50 }).where("id", "=", s.bea.householdId).execute();
    const own = [];
    for (let index = 0; index < 5; index += 1) own.push((await newExpense(s.mine, { receipt: { attachmentId: await upload(s.mine) } })).id);
    expect((await Promise.all(own.map((id) => share(s.mine, id, s.ana)))).map((reply) => reply.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await countIn(s.bea)).toBe(5);
    await assertLedgers(s.mine, s.ana);
  });

  it("RF-GAS-08 CA4, RF-GAS-01 CA6: reenviar el alta de un gasto ya pasado no crea otro: 409 con dónde está, también si coincide con el paso", async () => {
    const s = await scene();
    const body = { id: createId(), description: "Compra", amountCents: 1001 };
    await newExpense(s.mine, body);
    const { expense } = await shared(s.mine, body.id, s.ana);
    const where = { status: 409, json: { code: "EXPENSE_ALREADY_SHARED", data: { targetHouseholdId: s.ana.householdId, expenseId: expense.id } } };
    expect(await api(s.mine, "POST", "/expenses/expenses", body)).toMatchObject(where);
    expect(await countIn(s.mine)).toBe(0);
    // Si la fila vuelve por otra vía (reimportar de killbill), pasarla otra vez tampoco la duplica.
    await integrationDb().deleteFrom("expenses_shared_expense").where("expenseId", "=", body.id).execute();
    await newExpense(s.mine, body);
    await integrationDb().insertInto("expenses_shared_expense").values({ id: createId(), householdId: s.mine.householdId, expenseId: body.id, targetHouseholdId: s.ana.householdId, targetExpenseId: expense.id }).execute();
    expect(await share(s.mine, body.id, s.ana)).toMatchObject(where);
    expect(await countIn(s.bea)).toBe(1);

    for (let round = 0; round < 6; round += 1) {
      const again = { ...body, id: createId() };
      await newExpense(s.mine, again);
      const before = await countIn(s.bea);
      const [moved, ...resent] = await Promise.all([share(s.mine, again.id, s.ana), ...[1, 2, 3].map(() => api(s.mine, "POST", "/expenses/expenses", again))]);
      expect(moved?.status).toBe(200);
      for (const reply of resent) expect(reply.status === 201 || reply.json.code === "EXPENSE_ALREADY_SHARED", reply.text).toBe(true);
      expect((await getExpense(s.mine, again.id)).status).toBe(404);
      expect(await countIn(s.bea)).toBe(before + 1);
    }
  });

  it("RF-GAS-08 CA4 (a la vez): un alta que ya había comprobado el id espera al paso en marcha y no crea otro gasto", async () => {
    const s = await scene();
    const body = { id: createId(), description: "Compra", amountCents: 1001 };
    // El primer envío, aún sin confirmar: el segundo no lo ve y se queda esperando en la clave primaria.
    const db = integrationDb();
    const category = await categoryId(s.mine, "other");
    const held = await holdInTransaction(async (trx) => {
      await trx.insertInto("expenses_expense").values({ id: body.id, householdId: s.mine.householdId, description: "Compra", descriptionSearch: "compra", amountCents: 1001, currency: "EUR", date: today(), categoryId: category, paidByMemberId: s.mine.memberId, createdByMemberId: s.mine.memberId, splitStrategy: "EQUAL" }).execute();
      await trx.deleteFrom("expenses_expense").where("id", "=", body.id).execute();
      await trx.insertInto("expenses_shared_expense").values({ id: createId(), householdId: s.mine.householdId, expenseId: body.id, targetHouseholdId: s.ana.householdId, targetExpenseId: "destino" }).execute();
    });
    const pending = api(s.mine, "POST", "/expenses/expenses", body);
    await waitForLockWaiters(1);
    await held.release();
    expect(await pending).toMatchObject({ status: 409, json: { code: "EXPENSE_ALREADY_SHARED" } });
    expect(await db.selectFrom("expenses_expense").select("id").where("householdId", "=", s.mine.householdId).execute()).toEqual([]);
  });

  it("RF-GAS-08 CA9 (a la vez): si borran el hogar de destino, lo cierran para borrarlo o dan de baja a quien lo pasa, 404 y nada cambia", async () => {
    for (const change of ["delete", "schedule", "leave", "remove"] as const) {
      const s = await scene();
      const own = await newExpense(s.mine, { receipt: { attachmentId: await upload(s.mine) } });
      const held = await holdInTransaction(async (trx) => {
        await trx.selectFrom("core_household").select("id").where("id", "=", s.bea.householdId).forUpdate().execute();
        if (change === "delete") await trx.deleteFrom("core_household").where("id", "=", s.bea.householdId).execute();
        else if (change === "schedule") await trx.updateTable("core_household").set({ removalRequestedAt: new Date(), removalDueAt: new Date(Date.now() + 7 * 86_400_000), removalRequestedByUserId: s.bea.userId }).where("id", "=", s.bea.householdId).execute();
        else await trx.updateTable("core_member").set({ status: change === "leave" ? "LEFT" : "REMOVED", leftAt: new Date() }).where("id", "=", s.ana.memberId).execute();
      });
      const pending = share(s.mine, own.id, s.ana);
      await waitForLockWaiters(1);
      await held.release();
      const reply = await pending;
      expect([reply.status, reply.json.code], change).toEqual([404, "NOT_FOUND"]);
      await assertUntouched(s, own.id);
    }
  });

  it("RF-GAS-08, RF-NUC-141: una clave de API de solo lectura no pasa gastos", async () => {
    const s = await scene();
    const own = await newExpense(s.mine);
    await integrationDb().updateTable("core_api_key").set({ readOnly: true }).where("userId", "=", s.mine.userId).execute();
    expect(await share(s.mine, own.id, s.ana)).toMatchObject({ status: 403, json: { code: "API_KEY_READ_ONLY" } });
    await assertUntouched(s, own.id);
  });

  it("RF-GAS-08: si el gasto cambió desde que se vio, 409 EXPENSE_CONFLICT", async () => {
    const s = await scene();
    const own = await newExpense(s.mine);
    await ok(s.mine, "PATCH", `/expenses/expenses/${own.id}`, { amountCents: 2000 });
    expect((await share(s.mine, own.id, s.ana, { expectedUpdatedAt: own.updatedAt })).json.code).toBe("EXPENSE_CONFLICT");
    await assertUntouched(s, own.id);
    const fresh = (await getExpense(s.mine, own.id)).json;
    expect((await shared(s.mine, own.id, s.ana, { expectedUpdatedAt: fresh.updatedAt })).expense.amountCents).toBe(2000);
  });

  it("RF-GAS-08 CA9: con documentos en el archivador no se pasa", async () => {
    const s = await scene();
    const own = await newExpense(s.mine);
    await ok(s.mine, "POST", "/documents", { title: "Garantía", kind: "other", subject: { moduleId: "expenses", entityType: "expense", entityId: own.id } });
    expect(await share(s.mine, own.id, s.ana)).toMatchObject({ status: 409, json: { code: "EXPENSE_HAS_DOCUMENTS" } });
    await assertUntouched(s, own.id);
  });

  it("RF-GAS-08 CA9, RF-NUC-142: qué destinos no valen y con qué respuesta", async () => {
    const s = await scene();
    const own = await newExpense(s.mine);
    const stranger = await mcp.household();
    expect((await share(s.mine, own.id, stranger)).status).toBe(404);
    expect((await share(s.mine, own.id, createId())).status).toBe(404);
    expect((await share(s.mine, own.id, s.mine)).json.code).toBe("SHARE_TARGET_INVALID");
    const limited = await mcp.createKey(s.mine.userId, { householdId: s.mine.householdId });
    expect((await share({ ...s.mine, key: limited }, own.id, s.ana)).status).toBe(404);

    const set = (values: Record<string, unknown>) => integrationDb().updateTable("core_household").set(values).where("id", "=", s.bea.householdId).execute();
    const invalid = async () => expect(await share(s.mine, own.id, s.ana)).toMatchObject({ status: 422, json: { code: "SHARE_TARGET_INVALID" } });
    await set({ currency: "USD" });
    await invalid();
    await set({ currency: "EUR", status: "SETTLING" });
    await invalid();
    await set({ status: "ARCHIVED" });
    await invalid();
    // A la espera de borrarse no existe, también si se iba a archivar (RF-NUC-28).
    await set({ status: "ACTIVE", removalRequestedAt: new Date(), removalDueAt: new Date(Date.now() + 86_400_000), removalRequestedByUserId: s.bea.userId });
    expect((await share(s.mine, own.id, s.ana)).status).toBe(404);
    await set({ removalRequestedAt: null, removalDueAt: null, removalRequestedByUserId: null });
    await mcp.setModule(s.bea.householdId, "expenses", false);
    await invalid();
    await mcp.setModule(s.bea.householdId, "expenses", true);
    const role = (value: MemberRole) => integrationDb().updateTable("core_member").set({ role: value }).where("id", "=", s.ana.memberId).execute();
    await role("GUEST");
    await invalid();
    await role("LIMITED");
    await integrationDb().updateTable("core_member").set({ status: "LEFT" }).where("id", "=", s.ana.memberId).execute();
    expect((await share(s.mine, own.id, s.ana)).status).toBe(404);
    await integrationDb().updateTable("core_member").set({ status: "ACTIVE" }).where("id", "=", s.ana.memberId).execute();
    await assertUntouched(s, own.id);
    expect((await share(s.mine, own.id, s.ana)).status).toBe(200);
  });

  it("RF-GAS-08 CA9 (a la vez): si el hogar empieza a saldar cuentas mientras se pasa, no entra el gasto", async () => {
    const s = await scene();
    const own = await newExpense(s.mine, { receipt: { attachmentId: await upload(s.mine) } });
    const held = await holdInTransaction((trx) => trx.updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", s.bea.householdId).execute().then(() => trx.selectFrom("core_household").select("id").where("id", "=", s.bea.householdId).forUpdate().execute()));
    const pending = share(s.mine, own.id, s.ana);
    await waitForLockWaiters(1);
    await held.release();
    expect((await pending).json.code).toBe("SHARE_TARGET_INVALID");
    await assertUntouched(s, own.id);
  });

  it("RF-GAS-08 CA6, CA8: copia solo el ticket; otro miembro del destino no ve nada más del hogar personal", async () => {
    const s = await scene();
    const form = new FormData();
    form.set("file", new File([new Uint8Array(photo)], "psicologo-ana.jpg", { type: "image/jpeg" }));
    form.set("title", "Sesión con la psicóloga");
    const attachmentId = (await ok<{ id: string }>(s.mine, "POST", "/attachments", form)).id;
    const own = await newExpense(s.mine, { description: "Nombre viejo privado", receipt: { attachmentId } });
    await ok(s.mine, "PATCH", `/expenses/expenses/${own.id}`, { description: "Horno nuevo" });
    const { expense } = await shared(s.mine, own.id, s.ana);

    const copy = expense.receiptAttachmentId as string;
    expect(copy).not.toBe(attachmentId);
    const file = async (who: McpPerson, id: string) => app.request(`/api/v1/households/${who.householdId}/attachments/${id}/content`, { headers: { authorization: `Bearer ${who.key}` } });
    const attachments = await integrationDb().selectFrom("core_attachment").select(["id", "uploadedByMemberId"]).where("householdId", "=", s.bea.householdId).execute();
    expect(attachments).toEqual([{ id: copy, uploadedByMemberId: s.ana.memberId }]);
    expect(await integrationDb().selectFrom("core_attachment_link").select(["attachmentId", "role", "refId"]).where("householdId", "=", s.bea.householdId).execute()).toEqual([{ attachmentId: copy, role: "receipt", refId: expense.id }]);
    expect(await integrationDb().selectFrom("core_attachment_link").select("id").where("householdId", "=", s.mine.householdId).execute()).toEqual([]);
    expect(filesOf(s.bea)).toHaveLength(2);
    expect((await file(s.bea, attachmentId)).status).toBe(404);

    // El nombre del fichero y el título tampoco pasan: ni al enseñarlo ni al descargarlo.
    expect(await integrationDb().selectFrom("core_attachment").select(["originalName", "title"]).where("id", "=", copy).execute()).toEqual([{ originalName: "ticket.webp", title: null }]);
    const download = await file(s.bea, copy);
    expect([download.status, download.headers.get("content-disposition")]).toEqual([200, "inline; filename=\"ticket.webp\"; filename*=UTF-8''ticket.webp"]);

    const seen = [
      (await getExpense(s.bea, expense.id)).text,
      (await api(s.bea, "GET", "/activity?limit=100")).text,
      (await api(s.bea, "GET", "/search?q=horno")).text,
      (await api(s.bea, "GET", "/search?q=privado")).text,
      (await api(s.bea, "GET", "/notifications?limit=100")).text,
      (await api(s.bea, "GET", "/expenses/expenses")).text,
      JSON.stringify(await integrationDb().selectFrom("core_event_outbox").selectAll().where("householdId", "=", s.bea.householdId).execute()),
    ].join("\n");
    expect(seen).toContain("Horno nuevo");
    for (const secret of ["viejo", "sicolog", "sicólog", s.mine.householdId, s.mine.memberId, own.id, attachmentId, "Personal de Ana", "expense.shared"]) expect(seen, secret).not.toContain(secret);
    // El rastro solo está en el hogar personal, y como «pasado», no como borrado.
    const events = (await integrationDb().selectFrom("core_activity").select("event").where("householdId", "=", s.mine.householdId).where("event", "like", "expenses.%").execute()).map((row) => row.event).sort();
    expect(events).toEqual(["expenses.expense.created", "expenses.expense.shared", "expenses.expense.updated"]);
  });

  it("RF-GAS-08 CA6: un fallo después de copiar el ticket, o al final, lo revierte todo y no deja ficheros sueltos", async () => {
    const s = await scene();
    const own = await newExpense(s.mine, { receipt: { attachmentId: await upload(s.mine) } });
    expect((await share(s.mine, own.id, s.ana, { paidByMemberId: createId() })).json.code).toBe("INVALID_PAYER");
    await assertUntouched(s, own.id);

    for (const atCommit of [false, true]) {
      await withFailingInserts("expenses_shared_expense", { atCommit }, async () => {
        expect((await share(s.mine, own.id, s.ana)).status).toBe(500);
      });
      await assertUntouched(s, own.id);
    }
    // El fichero de origen falta: la copia falla.
    rmSync(path.join(dataDir, "attachments", s.mine.householdId), { recursive: true, force: true });
    expect((await share(s.mine, own.id, s.ana)).status).toBeGreaterThanOrEqual(400);
    await assertUntouched(s, own.id);
  });

  it("RF-GAS-08 CA7, RF-GAS-53 CA2: reimportar el extracto en el hogar personal no vuelve a crear el gasto, ni pidiéndolo", async () => {
    const s = await scene();
    const row = { date: daysAgo(3), amountCents: 4210, description: "SUPERMERCADO 123" };
    const load = (rows: unknown[]) => ok<{ created: number; skipped: number }>(s.mine, "POST", "/expenses/imports", { rows });
    expect(await load([row])).toMatchObject({ created: 1 });
    const own = (await ok<Page<Expense>>(s.mine, "GET", "/expenses/expenses")).items[0] as Expense;
    const { expense } = await shared(s.mine, own.id, s.ana);
    expect(await integrationDb().selectFrom("expenses_import_tombstone").select(["reason", "movedExpenseId", "householdId"]).where("householdId", "in", [s.mine.householdId, s.bea.householdId]).execute()).toEqual([
      { reason: "MOVED", movedExpenseId: expense.id, householdId: s.mine.householdId },
    ]);
    expect((await integrationDb().selectFrom("expenses_expense").select("importFingerprint").where("id", "=", expense.id).executeTakeFirstOrThrow()).importFingerprint).toBeNull();
    expect(await load([row])).toMatchObject({ created: 0, skipped: 1 });
    expect(await load([{ ...row, includeDeleted: true }])).toMatchObject({ created: 0, skipped: 1 });
  });

  it("RF-GAS-08 CA8, RF-GAS-57, RF-NUC-174: el coste de otro módulo queda sin gasto y una imputación desaparece; el destino no dice de dónde viene", async () => {
    const s = await scene("MEMBER", ["expenses", "vehicles"]);
    const car = createId();
    await integrationDb().insertInto("vehicles_vehicle").values({ id: car, householdId: s.mine.householdId, type: "CAR", name: "León", createdByMemberId: s.mine.memberId }).execute();
    await ok(s.mine, "POST", `/vehicles/vehicles/${car}/inspections`, { result: "FAVORABLE", inspectionDate: daysAgo(1), amountCents: 5000 });
    const linked = (await ok<Page<Expense>>(s.mine, "GET", "/expenses/expenses")).items[0] as Expense;
    expect(linked.origin?.moduleId).toBe("vehicles");
    const allocated = await newExpense(s.mine, { description: "Aceite" });
    await ok(s.mine, "POST", "/costs/allocate", { expenseId: allocated.id, subject: { moduleId: "vehicles", entityType: "vehicle", entityId: car } });
    for (const own of [linked, allocated]) expect((await shared(s.mine, own.id, s.ana, { categoryId: await categoryId(s.ana, "other") })).expense).toMatchObject({ origin: null, allocation: null });
    expect(await integrationDb().selectFrom("core_cost").select(["status", "amountCents"]).where("householdId", "in", [s.mine.householdId, s.bea.householdId]).execute()).toEqual([{ status: "DETACHED", amountCents: 5000 }]);
  });

  describe("serie (RF-GAS-08 CA5)", () => {
    const seriesOf = async (who: McpPerson) => (await ok<Page<RecurringSeries>>(who, "GET", "/expenses/recurring")).items;
    async function materialize(who: McpPerson): Promise<number> {
      const household = await integrationDb().selectFrom("core_household").select(["id", "type", "status", "timezone", "currency"]).where("id", "=", who.householdId).executeTakeFirstOrThrow();
      return (await materializeHousehold({ householdId: who.householdId, household, db: tenantDb(integrationDb(), who.householdId), actor: { kind: "system", memberId: null }, now: new Date() })).created;
    }

    it("RF-GAS-08 CA5: la primera ocurrencia se lleva la serie, con lo que se ve en el gasto; la próxima es futura y las ya creadas se quedan", async () => {
      const s = await scene();
      const start = daysAgo(15);
      const own = await newExpense(s.mine, { description: "Terapia de Ana", notes: "Consulta privada", amountCents: 1001, date: start, recurrence: { unit: "WEEK", every: 1 } });
      expect(await materialize(s.mine)).toBe(2);
      // Editar el gasto no toca la serie de origen, que conserva los textos quitados: no deben llegar al destino.
      await ok(s.mine, "PATCH", `/expenses/expenses/${own.id}`, { description: "Internet", notes: null, amountCents: 2000 });
      const split = { strategy: "CUSTOM", participants: [{ memberId: s.ana.memberId, value: 500 }, { memberId: s.bea.memberId, value: 1500 }] };
      const { expense } = await shared(s.mine, own.id, s.ana, { split, paidByMemberId: s.bea.memberId });

      expect(await seriesOf(s.mine)).toMatchObject([{ status: "ENDED" }]);
      const [moved, ...rest] = await seriesOf(s.ana);
      expect(rest).toEqual([]);
      expect(moved).toMatchObject({ status: "ACTIVE", unit: "WEEK", amountCents: 2000, description: "Internet", notes: null, startDate: start, nextRunDate: addToPlainDate(start, { weeks: 3 }), paidByMemberId: s.bea.memberId, allParticipants: false, createdByMemberId: s.ana.memberId });
      expect(moved?.splits.reduce((sum, part) => sum + (part.amountCents ?? 0), 0)).toBe(2000);
      const seen = (await api(s.bea, "GET", "/expenses/recurring")).text + (await api(s.bea, "GET", "/activity?limit=100")).text;
      for (const secret of ["Terapia", "Consulta"]) expect(seen).not.toContain(secret);
      expect(expense).toMatchObject({ seriesId: moved?.id, occurrenceDate: start, recurrence: { status: "ACTIVE" } });
      expect(await materialize(s.ana)).toBe(0);
      expect(await materialize(s.mine)).toBe(0);
      expect([await countIn(s.mine), await countIn(s.bea)]).toEqual([2, 1]);
      // La próxima ocurrencia nace bien repartida.
      await integrationDb().updateTable("expenses_recurring_series").set({ nextRunDate: today() }).where("id", "=", moved?.id ?? "").execute();
      expect(await materialize(s.ana)).toBeGreaterThan(0);
      await assertLedgers(s.mine, s.ana);
    });

    it("RF-GAS-08 CA5, RF-GAS-52 CA3: tras cambiar cada cuánto se repite, el primer gasto sigue siendo el primero y uno posterior no lo es", async () => {
      const s = await scene();
      const start = daysAgo(15);
      const own = await newExpense(s.mine, { description: "Internet", amountCents: 3000, date: start, recurrence: { unit: "WEEK", every: 1 } });
      expect(await materialize(s.mine)).toBe(2);
      const [series] = await seriesOf(s.mine);
      if (!series) throw new Error("sin serie");
      await ok(s.mine, "PUT", `/expenses/recurring/${series.id}`, {
        description: series.description, amountCents: series.amountCents, categoryId: series.categoryId, paidByMemberId: series.paidByMemberId,
        notes: series.notes, tagIds: series.tagIds, unit: "WEEK", every: 2, endDate: null, expectedUpdatedAt: series.updatedAt,
      });
      expect(await seriesOf(s.mine)).toMatchObject([{ firstDate: start }]);
      // El primer gasto de la regla nueva no es el primero de la serie.
      const [edited] = await seriesOf(s.mine);
      const later = await integrationDb().selectFrom("expenses_expense").select("id").where("seriesId", "=", series.id).orderBy("occurrenceDate", "desc").executeTakeFirstOrThrow();
      await integrationDb().updateTable("expenses_expense").set({ occurrenceDate: edited!.startDate }).where("id", "=", later.id).execute();
      await shared(s.mine, later.id, s.ana, {});
      expect(await seriesOf(s.ana)).toHaveLength(0);
      await shared(s.mine, own.id, s.ana, {});
      expect(await seriesOf(s.mine)).toMatchObject([{ status: "ENDED" }]);
      expect(await seriesOf(s.ana)).toMatchObject([{ firstDate: start }]);
    });

    it("RF-GAS-08 CA5: otra ocurrencia, o una serie terminada, no se la lleva", async () => {
      const s = await scene();
      const own = await newExpense(s.mine, { date: daysAgo(8), recurrence: { unit: "WEEK", every: 1 } });
      await materialize(s.mine);
      const second = (await ok<Page<Expense>>(s.mine, "GET", "/expenses/expenses")).items.find((item) => item.id !== own.id) as Expense;
      expect((await shared(s.mine, second.id, s.ana)).expense.seriesId).toBeNull();
      const [series] = await seriesOf(s.mine);
      expect(series?.status).toBe("ACTIVE");
      await ok(s.mine, "POST", `/expenses/recurring/${series?.id}/end`, {});
      expect((await shared(s.mine, own.id, s.ana)).expense.seriesId).toBeNull();
      expect(await seriesOf(s.ana)).toEqual([]);
    });

    it("RF-GAS-08 CA5: quien no puede crear series en el destino no pasa el gasto que la arrastra (403) y no cambia nada", async () => {
      const s = await scene("LIMITED");
      const own = await newExpense(s.mine, { recurrence: { unit: "MONTH", every: 1 } });
      expect((await share(s.mine, own.id, s.ana)).status).toBe(403);
      await assertUntouched(s, own.id);
      expect(await seriesOf(s.mine)).toMatchObject([{ status: "ACTIVE" }]);
    });
  });

  it("RF-GAS-08, RF-GAS-42, RF-GAS-34 CA5: con secuencias al azar de crear, pasar, cerrar, confirmar, anular y reabrir, los dos libros cuadran siempre", async () => {
    for (const seed of [7, 42, 2026]) {
      let state = seed;
      const random = (max: number) => {
        state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
        return Math.floor((state / 0x80000000) * max);
      };
      const s = await scene();
      const carl = await mcp.join(s.bea.householdId, "MEMBER", "Carlos");
      const child = createId();
      await integrationDb().insertInto("core_member").values({ id: child, householdId: s.bea.householdId, displayName: "Nico", role: "LIMITED" }).execute();
      const members = [s.ana.memberId, s.bea.memberId, carl.memberId, child];
      const people = [s.ana, s.bea, carl];
      let settling = false;
      const split = () => ({ strategy: "EQUAL", participants: members.filter((_, index) => index === random(4) || random(2) === 0).concat(child).filter((id, index, all) => all.indexOf(id) === index).map((memberId) => ({ memberId })) });
      const settlements = async (status: string) => (await ok<Page<Settlement>>(s.bea, "GET", `/expenses/settlements?status=${status}&limit=100`)).items;
      const context = { householdId: s.bea.householdId, db: tenantDb(integrationDb(), s.bea.householdId) };
      for (let step = 0; step < 24; step += 1) {
        const trace = `semilla ${seed}, paso ${step}`;
        const action = random(7);
        if (action === 0) await newExpense(s.mine, { amountCents: 1 + random(9999) });
        else if (action === 1 && !settling) await newExpense(people[random(3)] as McpPerson, { amountCents: 1 + random(9999), split: split() });
        else if (action === 2) {
          const own = await newExpense(s.mine, { amountCents: 1 + random(9999) });
          const reply = await share(s.mine, own.id, s.ana, { split: split(), paidByMemberId: people[random(3)]?.memberId });
          expect(reply.status, `${trace}: ${reply.text}`).toBe(settling ? 422 : 200);
        } else if (action === 3) {
          settling = !settling;
          await ok(s.bea, "POST", "/status", { status: settling ? "SETTLING" : "ACTIVE" });
          if (settling) {
            await proposeClosingPayments({ ...context, now: new Date() }, new Date());
            expect((await ok<{ plan: unknown[] }>(s.bea, "GET", "/expenses/balances")).plan, trace).toEqual([]);
          }
        } else if (action === 4 || action === 5) {
          const [pending] = await settlements("PENDING");
          const receiver = people.find((who) => who.memberId === pending?.toMemberId);
          if (pending) await ok(receiver ?? s.bea, "POST", `/expenses/settlements/${pending.id}/confirm`, {});
        } else if (action === 6) {
          const [confirmed] = await settlements("CONFIRMED");
          if (confirmed && random(2) === 0) await ok(s.bea, "POST", `/expenses/settlements/${confirmed.id}/void`, {});
          else if (!settling) await ok(s.bea, "PUT", `/expenses/member-profiles/${child}/guardians`, { guardianMemberIds: random(2) === 0 ? [] : [s.ana.memberId, s.bea.memberId] });
        }
        await assertLedgers(s.mine, s.bea);
      }
    }
  });
});
