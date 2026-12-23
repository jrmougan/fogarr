import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { createPurchase } from "@/modules/pets/server/supply-purchases.service";
import { removeSuppliesOf } from "@/modules/pets/server/supplies.service";
import { forecastSupplies } from "@/modules/pets/server/supply-forecast.job";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";

// Dieta, suministros, compras y propuestas a la lista de la compra contra PostgreSQL REAL
// (docs/spec/04-mascotas.md, apartados 3.9 y 8.6). Cada prueba trabaja en un hogar nuevo.

describe.skipIf(!integrationDatabaseAvailable())("mascotas: dieta y suministros (PostgreSQL)", () => {
  let h: PetsHarness;
  beforeAll(async () => {
    h = await startPetsHarness("fogarr_pets_supplies");
  });
  afterAll(() => h?.stop());

  const today = todayIn("Europe/Madrid", new Date());
  const day = (days: number) => addToPlainDate(today, { days });
  const noon = (days: number) => new Date(`${day(days)}T11:00:00.000Z`);

  async function ok(user: User, method: string, url: string, body?: unknown) {
    const reply = await user.send(method, url, body);
    expect(reply.status, `${method} ${url}: ${reply.text}`).toBeLessThan(300);
    return reply.json;
  }
  async function fails(user: User, method: string, url: string, body: unknown, status: number, code?: string) {
    const reply = await user.send(method, url, body);
    expect(reply.status, `${method} ${url}: ${reply.text}`).toBe(status);
    if (code) expect(reply.json.code).toBe(code);
    return reply.json;
  }
  /** Diez días por envase y siete de antelación: avisa a los tres días de comprar. */
  const FOOD = { name: "Pienso A", category: "FOOD", packageQuantity: 3_000, packageUnit: "GRAM", dailyConsumption: 300, restockMode: "ESTIMATED" };
  async function setup() {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    return {
      home,
      petId,
      supply: (body: object = {}, user = h.ana) => ok(user, "POST", home.P("/supplies"), { petId, ...FOOD, ...body }),
      get: (id: string, user = h.ana) => ok(user, "GET", home.P(`/supplies/${id}`)),
      patch: (id: string, body: object) => ok(h.ana, "PATCH", home.P(`/supplies/${id}`), body),
      buy: (supplyId: string, body: object = {}, user = h.ana) => ok(user, "POST", home.P("/supply-purchases"), { supplyId, ...body }),
      ask: (id: string, user = h.ana) => ok(user, "POST", home.P(`/supplies/${id}/request-restock`)),
      diet: (body: object = {}) => ok(h.ana, "POST", home.P("/diets"), { petId, foodName: "Pienso A", foodType: "DRY", ...body }),
      diets: async () => (await ok(h.ana, "GET", home.P(`/diets?petId=${petId}`))).items,
      api: (rest: string) => `/api/v1/households/${home.id}${rest}`,
    };
  }
  const pending = async (id: string) => (await h.reminders("supply", id)).filter((reminder) => reminder.status === "PENDING");
  const proposals = (supplyId: string) =>
    integrationDb().selectFrom("core_list_proposal").select(["id", "status", "text", "createdByMemberId"]).where("sourceModule", "=", "pets").where("sourceType", "=", "supply").where("sourceId", "=", supplyId).orderBy("createdAt").orderBy("id").execute();
  const run = (now: Date) => forecastSupplies({}, { now, signal: new AbortController().signal } as Parameters<typeof forecastSupplies>[1]);
  const setModule = (home: Home, moduleId: string, enabled: boolean) => integrationDb().updateTable("core_household_module").set({ enabled }).where("householdId", "=", home.id).where("moduleId", "=", moduleId).execute();
  const expenseOf = async (purchaseId: string) => {
    const cost = await h.costOf("supplyPurchase", purchaseId);
    return integrationDb().selectFrom("expenses_expense").select(["id", "amountCents", "date", "description"]).where("id", "=", cost?.providerRefId ?? "").executeTakeFirst();
  };

  // -------------------------------------------------------------------------------------
  // Dieta

  it("RF-MAS-90: una dieta nueva cierra la vigente el día antes, y las anteriores quedan en el historial", async () => {
    const { diet, diets, home } = await setup();
    const first = await diet({ startDate: day(-30), brand: "Marca A", dailyAmountGrams: 300, mealsPerDay: 2, mealTimes: ["20:00", "08:00"], notes: "Nota" });
    expect(first).toMatchObject({ startDate: day(-30), endDate: null, dailyAmountGrams: 300, mealsPerDay: 2, mealTimes: ["08:00", "20:00"], canUpdate: true });
    const second = await diet({ foodName: "Pienso B" });
    expect(await diets()).toMatchObject([{ id: second.id, startDate: today, endDate: null }, { id: first.id, endDate: day(-1) }]);
    expect(await ok(h.eva, "GET", home.P(`/diets/${first.id}`))).toMatchObject({ canUpdate: false, canDelete: false });
    await ok(h.ana, "DELETE", home.P(`/diets/${second.id}`));
    expect(await diets()).toMatchObject([{ id: first.id, endDate: day(-1) }]);
    expect(await ok(h.ana, "PATCH", home.P(`/diets/${first.id}`), { endDate: null })).toMatchObject({ endDate: null });
  });

  it("RF-MAS-90 c: dos dietas no se pisan, tampoco al corregir las fechas", async () => {
    const { diet, home, petId } = await setup();
    const old = await diet({ startDate: day(-30) });
    const current = await diet({ startDate: day(-10) });
    for (const startDate of [day(-10), day(-20), day(-40)]) await fails(h.ana, "POST", home.P("/diets"), { petId, foodName: "X", foodType: "DRY", startDate }, 409, "PET_DIET_OVERLAP");
    // Un alta rechazada no cierra la vigente.
    expect(await ok(h.ana, "GET", home.P(`/diets/${current.id}`))).toMatchObject({ endDate: null });
    await fails(h.ana, "PATCH", home.P(`/diets/${old.id}`), { endDate: null }, 409, "PET_DIET_OVERLAP");
    await fails(h.ana, "PATCH", home.P(`/diets/${old.id}`), { endDate: day(-10) }, 409, "PET_DIET_OVERLAP");
    await fails(h.ana, "PATCH", home.P(`/diets/${current.id}`), { startDate: day(-11) }, 409, "PET_DIET_OVERLAP");
    await fails(h.ana, "PATCH", home.P(`/diets/${old.id}`), { endDate: day(-31) }, 422);
    expect(await ok(h.ana, "PATCH", home.P(`/diets/${old.id}`), { endDate: day(-15), foodName: "Pienso C" })).toMatchObject({ endDate: day(-15), foodName: "Pienso C" });
  });

  it("RF-MAS-90 c: de dos dietas a la vez entra una y la otra recibe 409", async () => {
    const { diet, diets, home, petId } = await setup();
    await diet({ startDate: day(-5) });
    const both = await Promise.all(["A", "B"].map((foodName) => h.ana.send("POST", home.P("/diets"), { petId, foodName, foodType: "DRY" })));
    expect(both.map((reply) => reply.status).sort()).toEqual([201, 409]);
    expect(both.find((reply) => reply.status === 409)?.json.code).toBe("PET_DIET_OVERLAP");
    expect((await diets()).map((row: { endDate: string | null }) => row.endDate)).toEqual([null, day(-1)]);
  });

  it("RF-MAS-90 (suministro) y RF-MAS-91 c: solo enlaza uno de esa mascota o de todas, y lo suelta si pasa a otra; con compras no pasa", async () => {
    const { diet, home, petId, supply, patch, buy } = await setup();
    const other = await h.newPet(home, { name: "Otra" });
    const [shared, foreign] = [await supply({ petId: null }), await supply({ petId: other })];
    await fails(h.ana, "POST", home.P("/diets"), { petId, foodName: "X", foodType: "DRY", supplyId: foreign.id }, 404);
    const linked = await diet({ supplyId: shared.id });
    expect(linked).toMatchObject({ supplyId: shared.id, supplyName: "Pienso A" });
    await fails(h.ana, "PATCH", home.P(`/diets/${linked.id}`), { supplyId: foreign.id }, 404);
    await patch(shared.id, { petId });
    expect(await ok(h.ana, "GET", home.P(`/diets/${linked.id}`))).toMatchObject({ supplyId: shared.id });
    await patch(shared.id, { petId: other });
    expect(await ok(h.ana, "GET", home.P(`/diets/${linked.id}`))).toMatchObject({ supplyId: null });
    await buy(shared.id);
    await fails(h.ana, "PATCH", home.P(`/supplies/${shared.id}`), { petId }, 422);
    expect(await patch(shared.id, { petId: other, brand: "Marca A" })).toMatchObject({ petId: other, brand: "Marca A" });
  });

  // -------------------------------------------------------------------------------------
  // Suministros

  it("RF-MAS-91: cada modo pide lo suyo; se listan por cuándo se acaban, con los de todas, y se paginan", async () => {
    const { home, petId, supply, buy, patch } = await setup();
    for (const [body, field] of [[{ dailyConsumption: null }, "dailyConsumption"], [{ packageQuantity: null }, "packageQuantity"], [{ restockMode: "FIXED_INTERVAL" }, "restockIntervalDays"]] as const) {
      expect((await fails(h.ana, "POST", home.P("/supplies"), { petId, ...FOOD, ...body }, 422)).data).toMatchObject({ field });
    }
    const shop = await h.newContact(home, "Tienda A", ["shop"]);
    const food = await supply({ shopContactId: shop, usualPriceCents: 4_500, brand: "Marca A" });
    expect(food).toMatchObject({ petId, petName: "Nube", leadDays: 7, lastPurchasedOn: null, estimatedRunOutDate: null, restockOn: null, usualPriceCents: 4_500, shopContact: { name: "Tienda A" }, isActive: true });
    await fails(h.ana, "PATCH", home.P(`/supplies/${food.id}`), { dailyConsumption: null }, 422);
    const litter = await supply({ petId: null, name: "Arena A", category: "LITTER", restockMode: "FIXED_INTERVAL", restockIntervalDays: 5 });
    const other = await supply({ petId: await h.newPet(home, { name: "Otra" }), name: "Premios A", restockMode: "MANUAL" });
    await buy(food.id);
    await buy(litter.id);
    const names = async (query: string) => (await ok(h.ana, "GET", home.P(`/supplies${query}`))).items.map((row: { name: string }) => row.name);
    expect(await names("")).toEqual(["Arena A", "Pienso A", "Premios A"]);
    expect(await names(`?petId=${petId}`)).toEqual(["Arena A", "Pienso A"]);
    const seen: string[] = [];
    for (let cursor = ""; ; ) {
      const page = await ok(h.ana, "GET", home.P(`/supplies?limit=1${cursor}`));
      seen.push(...page.items.map((row: { name: string }) => row.name));
      if (page.nextCursor === null) break;
      cursor = `&cursor=${page.nextCursor}`;
    }
    expect(seen).toEqual(["Arena A", "Pienso A", "Premios A"]);
    await patch(other.id, { isActive: false });
    expect(await names("")).toEqual(["Arena A", "Pienso A"]);
    expect(await names("?includeInactive=true")).toHaveLength(3);
  });

  it("RF-MAS-92: comprar recalcula cuándo se acaba y mueve su único aviso; borrar la compra lo devuelve", async () => {
    const { home, supply, buy, get } = await setup();
    const food = await supply();
    expect(await pending(food.id)).toEqual([]);
    await fails(h.ana, "POST", home.P("/supply-purchases"), { supplyId: food.id, purchasedOn: day(3) }, 422);
    await buy(food.id, { purchasedOn: day(-2), packages: 2 });
    expect(await get(food.id)).toMatchObject({ lastPurchasedOn: day(-2), estimatedRunOutDate: day(18), restockOn: day(11) });
    expect(await pending(food.id)).toMatchObject([{ kind: "pets.supply.restock", dedupeKey: `pets:supply:${food.id}`, dueDate: day(11), leadTimes: [0] }]);
    const second = await buy(food.id);
    expect(await get(food.id)).toMatchObject({ lastPurchasedOn: today, estimatedRunOutDate: day(28) });
    expect(await h.reminders("supply", food.id)).toMatchObject([{ status: "PENDING", dueDate: day(21) }]);
    // Una anterior que faltaba cuenta en su sitio: se gastó antes.
    const old = await buy(food.id, { purchasedOn: day(-60) });
    expect(await get(food.id)).toMatchObject({ lastPurchasedOn: today, estimatedRunOutDate: day(28) });
    expect((await ok(h.ana, "GET", home.P(`/supply-purchases?supplyId=${food.id}`))).items.map((row: { purchasedOn: string }) => row.purchasedOn)).toEqual([today, day(-2), day(-60)]);
    await ok(h.ana, "DELETE", home.P(`/supply-purchases/${second.id}`));
    await ok(h.ana, "DELETE", home.P(`/supply-purchases/${old.id}`));
    expect(await get(food.id)).toMatchObject({ lastPurchasedOn: day(-2), estimatedRunOutDate: day(18) });
    expect(await pending(food.id)).toMatchObject([{ dueDate: day(11) }]);
  });

  it("RF-MAS-92 b: dos compras a la vez cuentan las dos, también en uno de todas las mascotas", async () => {
    const { supply, home, get } = await setup();
    for (const petId of [undefined, null]) {
      const food = await supply(petId === undefined ? {} : { petId });
      const both = await Promise.all([1, 2, 3].map(() => h.ana.send("POST", home.P("/supply-purchases"), { supplyId: food.id })));
      expect(both.map((reply) => reply.status)).toEqual([201, 201, 201]);
      expect(await get(food.id)).toMatchObject({ estimatedRunOutDate: day(30) });
      expect(await h.reminders("supply", food.id)).toMatchObject([{ status: "PENDING", dueDate: day(23) }]);
    }
  });

  it("RF-MAS-92 (reintento): el mismo id no duplica la compra ni su gasto, tampoco a la vez; con otros datos, 409", async () => {
    const { supply, home, get } = await setup();
    const food = await supply();
    const url = home.P("/supply-purchases");
    const body = { id: createId(), supplyId: food.id, purchasedOn: today, packages: 1, cost: { amountCents: 2_000 } };
    const replies = await Promise.all([1, 2, 3].map(() => h.ana.send("POST", url, body)));
    expect(replies.map((reply) => [reply.status, reply.json.id])).toEqual([1, 2, 3].map(() => [201, body.id]));
    expect(await ok(h.ana, "POST", url, body)).toMatchObject({ id: body.id, cost: { amountCents: 2_000 } });
    expect(await get(food.id)).toMatchObject({ estimatedRunOutDate: day(10) });
    expect(await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", home.id).execute()).toHaveLength(1);
    await fails(h.ana, "POST", url, { ...body, packages: 2 }, 409, "PET_RECORD_ALREADY_SAVED");
  });

  it("RF-MAS-91 y RF-MAS-92 c: cambiar la regla mueve el aviso; en `MANUAL` o desactivado no hay; repetirlo no lo duplica", async () => {
    const { home, petId, supply, buy, patch } = await setup();
    const food = await supply();
    await buy(food.id);
    expect(await patch(food.id, { dailyConsumption: 100, leadDays: 10 })).toMatchObject({ estimatedRunOutDate: day(30), restockOn: day(20) });
    expect(await pending(food.id)).toMatchObject([{ dueDate: day(20), assignees: [] }]);
    await ok(h.ana, "PATCH", home.P(`/pets/${petId}`), { primaryCarerMemberId: home.carlos });
    expect(await pending(food.id)).toMatchObject([{ dueDate: day(20), assignees: [home.carlos] }]);
    expect(await patch(food.id, { restockMode: "MANUAL" })).toMatchObject({ lastPurchasedOn: today, estimatedRunOutDate: null, restockOn: null });
    expect(await pending(food.id)).toEqual([]);
    await patch(food.id, { restockMode: "FIXED_INTERVAL", restockIntervalDays: 40 });
    expect(await pending(food.id)).toMatchObject([{ dueDate: day(30) }]);
    expect(await patch(food.id, { isActive: false })).toMatchObject({ restockOn: null, canRequestRestock: false });
    expect(await pending(food.id)).toEqual([]);
    await patch(food.id, { isActive: true, name: "Pienso B" });
    await run(noon(0));
    await run(noon(0));
    expect(await h.reminders("supply", food.id)).toMatchObject([{ status: "PENDING", dueDate: day(30), titleParams: { supply: "Pienso B" } }]);
  });

  it("RF-MAS-92 b (historial): cambiar el envase o el consumo solo recalcula la última compra", async () => {
    const { supply, buy, patch, get } = await setup();
    const food = await supply();
    for (const ago of [30, 20, 10, 0]) await buy(food.id, { purchasedOn: day(-ago) });
    expect(await get(food.id)).toMatchObject({ estimatedRunOutDate: day(10) });
    expect(await patch(food.id, { packageQuantity: 6_000 })).toMatchObject({ estimatedRunOutDate: day(20) });
    expect(await patch(food.id, { packageQuantity: 3_000, dailyConsumption: 150 })).toMatchObject({ estimatedRunOutDate: day(20) });
    expect(await patch(food.id, { dailyConsumption: 300 })).toMatchObject({ estimatedRunOutDate: day(10) });
  });

  it("RF-MAS-93 a y d (ciclo): una compra antigua no reabre lo descartado, y la propuesta sigue al suministro", async () => {
    const { supply, buy, patch, api } = await setup();
    const food = await supply();
    await buy(food.id, { purchasedOn: day(-5) });
    await run(noon(0));
    expect(await proposals(food.id)).toMatchObject([{ status: "PENDING" }]);
    // Con otro nombre, la que esperaba se retira y el repaso propone la nueva.
    await patch(food.id, { name: "Pienso B" });
    expect(await proposals(food.id)).toEqual([]);
    await run(noon(0));
    expect(await proposals(food.id)).toMatchObject([{ status: "PENDING", text: "Pienso B" }]);
    // Se gasta más despacio: ya no toca.
    await patch(food.id, { dailyConsumption: 30 });
    await run(noon(0));
    expect(await proposals(food.id)).toEqual([]);
    await patch(food.id, { dailyConsumption: 300 });
    await run(noon(0));
    const last = (await proposals(food.id)).at(-1);
    await ok(h.ana, "POST", api(`/list-proposals/${last?.id}/dismiss`));
    await buy(food.id, { purchasedOn: day(-200) });
    await run(noon(0));
    expect((await proposals(food.id)).filter((row) => row.status === "PENDING")).toEqual([]);
  });

  it("RF-MAS-91 d: lo de todas calla sin mascotas en casa, al ceder o borrar la última, y vuelve con la siguiente", async () => {
    const { home, petId, supply, buy, get } = await setup();
    const shared = await supply({ petId: null });
    await buy(shared.id, { purchasedOn: day(-5) });
    await run(noon(0));
    expect([await pending(shared.id), await proposals(shared.id)]).toMatchObject([[{}], [{ status: "PENDING" }]]);
    const quiet = async () => {
      expect([await pending(shared.id), await proposals(shared.id)]).toEqual([[], []]);
      await run(noon(1));
      expect([await pending(shared.id), await proposals(shared.id)]).toEqual([[], []]);
      expect(await get(shared.id)).toMatchObject({ isActive: true });
    };
    await ok(h.ana, "PUT", home.P(`/pets/${petId}/status`), { status: "REHOMED" });
    await quiet();
    await ok(h.ana, "PUT", home.P(`/pets/${petId}/status`), { status: "ACTIVE" });
    expect(await pending(shared.id)).toHaveLength(1);
    await run(noon(1));
    expect(await proposals(shared.id)).toMatchObject([{ status: "PENDING" }]);
    await ok(h.ana, "DELETE", home.P(`/pets/${petId}`), { confirmName: (await ok(h.ana, "GET", home.P(`/pets/${petId}`))).name });
    await quiet();
    await h.newPet(home, { name: "Otra" });
    expect(await pending(shared.id)).toHaveLength(1);
  });

  // -------------------------------------------------------------------------------------
  // Costes

  it("RF-MAS-111: el gasto es genérico, solo lleva el ticket y se apunta a la mascota o, si es de todas, al suministro", async () => {
    const { home, petId, supply, buy } = await setup();
    const [food, shared] = [await supply({ category: "ANTIPARASITIC", name: "Producto A" }), await supply({ petId: null, name: "Arena A" })];
    const ticket = await h.ana.upload(home);
    const own = await buy(food.id, { purchasedOn: day(-1), receiptAttachmentIds: [ticket], cost: { amountCents: 4_550, paidByMemberId: home.berta } });
    expect(own).toMatchObject({ petId, receiptAttachmentIds: [ticket], cost: { amountCents: 4_550, date: day(-1), status: "LINKED", paidByMemberId: home.berta, description: "Suministros · Nube" } });
    const expense = await expenseOf(own.id);
    expect(expense).toMatchObject({ amountCents: 4_550, date: day(-1) });
    expect(JSON.stringify([expense, await h.costOf("supplyPurchase", own.id), await h.activity(home, "pets.supplyPurchase.recorded")])).not.toMatch(/Producto A|ANTIPARASITIC/);
    expect((await integrationDb().selectFrom("core_attachment_link").select("attachmentId").where("refModule", "=", "expenses").where("refId", "=", expense?.id ?? "").execute()).map((link) => link.attachmentId)).toEqual([ticket]);
    expect(await h.costOf("supplyPurchase", own.id)).toMatchObject({ subjectType: "pet", subjectId: petId });
    const common = await buy(shared.id, { cost: { amountCents: 900 } });
    expect(common).toMatchObject({ petId: null, cost: { description: "Suministros de las mascotas" } });
    expect(await h.costOf("supplyPurchase", common.id)).toMatchObject({ subjectType: "supply", subjectId: shared.id });
    expect((await h.activity(home, "pets.supplyPurchase.recorded")).map((row) => row.summaryKey)).toEqual(["pets.activity.supplyPurchase.recorded", "pets.activity.sharedSupplyPurchase.recorded"]);
  });

  it("RF-MAS-111 (ajustes): sin gasto si lo dicen los ajustes o si el hogar está saldando, y la compra se guarda igual", async () => {
    const { home, supply, buy } = await setup();
    const food = await supply();
    await ok(h.ana, "PATCH", home.P("/settings"), { createExpenseByDefault: false });
    expect((await buy(food.id, { cost: { amountCents: 100 } })).cost).toMatchObject({ status: "UNLINKED" });
    expect((await buy(food.id, { cost: { amountCents: 100, createExpense: true } })).cost).toMatchObject({ status: "LINKED" });
    await integrationDb().updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", home.id).execute();
    expect((await buy(food.id, { cost: { amountCents: 100, createExpense: true } })).cost).toMatchObject({ status: "UNLINKED", warning: { code: "COST_NOT_LINKED" } });
  });

  it("RF-MAS-115 (compras): al borrar una compra o el suministro se elige si se conserva el gasto", async () => {
    const { home, supply, buy, get } = await setup();
    const alive = async (id: string | undefined) => (await integrationDb().selectFrom("expenses_expense").select("id").where("id", "=", id ?? "").execute()).length;
    const food = await supply();
    const bought = [await buy(food.id, { cost: { amountCents: 1 } }), await buy(food.id, { cost: { amountCents: 2 } }), await buy(food.id, { cost: { amountCents: 3 } })];
    const expenses = await Promise.all(bought.map(async (row) => (await expenseOf(row.id))?.id));
    // Antes de borrar se dice cuántos documentos se van: los de las compras y los de sus gastos.
    const paper = (moduleId: string, entityType: string, entityId: string | undefined) => ok(h.ana, "POST", `/api/v1/households/${home.id}/documents`, { title: "Papel A", kind: "other", subject: { moduleId, entityType, entityId } });
    await paper("pets", "supplyPurchase", bought[2].id);
    await paper("expenses", "expense", expenses[1]);
    expect(await get(food.id)).toMatchObject({ documentCount: 1, expenseDocumentCount: 1 });
    expect(await get(food.id, h.eva)).toMatchObject({ documentCount: 0, expenseDocumentCount: 0 });
    await ok(h.ana, "DELETE", home.P(`/supply-purchases/${bought[0].id}`), { deleteExpense: false });
    await ok(h.ana, "DELETE", home.P(`/supply-purchases/${bought[1].id}`), { deleteExpense: true });
    expect(await Promise.all(expenses.map(alive))).toEqual([1, 0, 1]);
    await ok(h.ana, "DELETE", home.P(`/supplies/${food.id}`), { deleteExpense: false });
    expect(await Promise.all(expenses.map(alive))).toEqual([1, 0, 1]);
    for (const row of bought) expect(await h.costOf("supplyPurchase", row.id)).toBeUndefined();
    expect(await pending(food.id)).toEqual([]);
    await fails(h.ana, "GET", home.P(`/supply-purchases/${bought[2].id}`), undefined, 404);
  });

  it("RF-MAS-111 y RF-MAS-91 (permisos): sin `pets.cost.read` no se ven ni se escriben importes ni tickets", async () => {
    const { home, supply, buy, get } = await setup();
    const food = await supply({ usualPriceCents: 4_500 });
    const ticket = await h.ana.upload(home);
    const purchase = await buy(food.id, { receiptAttachmentIds: [ticket], cost: { amountCents: 4_550 } });
    expect(await get(food.id, h.eva)).toMatchObject({ usualPriceCents: null, canUpdate: false, canDelete: false, canRequestRestock: false });
    expect(await ok(h.eva, "GET", home.P(`/supply-purchases/${purchase.id}`))).toMatchObject({ receiptAttachmentIds: [], cost: null, canDelete: false });
    // Tampoco por la puerta de los adjuntos (el que pasó a un gasto lo enseña Gastos, con sus permisos).
    const loose = await h.ana.upload(home);
    await buy(food.id, { receiptAttachmentIds: [loose] });
    const files = `/api/v1/households/${home.id}/attachments`;
    expect((await ok(h.ana, "GET", `${files}?refModule=pets&refType=supplyPurchase&refId=${purchase.id}`)).items).toHaveLength(1);
    expect((await h.eva.send("GET", `${files}?refModule=pets&refType=supplyPurchase&refId=${purchase.id}`)).status).toBe(404);
    expect((await h.eva.send("GET", `${files}/${loose}/content`)).status).toBe(404);
    const full = await h.contextOf(h.carlos, home);
    const ctx = { ...full, can: (permission: string) => permission !== "pets.cost.read" && full.can(permission), denial: (permission: string) => (permission === "pets.cost.read" ? ("role" as const) : full.denial(permission)) };
    await expect(createPurchase(ctx, { householdId: home.id, supplyId: food.id, cost: { amountCents: 1 } }, h.t)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await createPurchase(ctx, { householdId: home.id, supplyId: food.id }, h.t)).toMatchObject({ cost: null });
  });

  // -------------------------------------------------------------------------------------
  // Propuestas a la lista de la compra

  it("RF-MAS-93 a, c y d: el día del aviso se propone una vez; descartada no vuelve hasta la siguiente compra", async () => {
    const { home, supply, buy, get, api } = await setup();
    for (const petId of [undefined, null]) {
      const food = await supply(petId === undefined ? {} : { petId });
      await buy(food.id);
      await run(noon(2));
      expect(await proposals(food.id)).toEqual([]);
      await run(noon(3));
      await run(noon(3));
      const [first, ...rest] = await proposals(food.id);
      expect(rest).toEqual([]);
      expect(first).toMatchObject({ status: "PENDING", text: "Pienso A", createdByMemberId: null });
      expect(await get(food.id)).toMatchObject({ pendingProposalId: first?.id, canRequestRestock: true });
      await ok(h.ana, "POST", api(`/list-proposals/${first?.id}/dismiss`));
      await run(noon(4));
      expect((await proposals(food.id)).map((row) => row.status)).toEqual(["DISMISSED"]);
      // El botón sigue disponible.
      const asked = await ok(h.ana, "POST", home.P(`/supplies/${food.id}/request-restock`));
      expect(await get(food.id)).toMatchObject({ pendingProposalId: asked.proposalId });
      await buy(food.id);
      expect((await proposals(food.id)).map((row) => row.status)).toEqual(["DISMISSED"]);
      expect(await get(food.id)).toMatchObject({ pendingProposalId: null, restockOn: day(13) });
      await run(noon(12));
      expect(await proposals(food.id)).toHaveLength(1);
      await run(noon(13));
      expect((await proposals(food.id)).map((row) => row.status)).toEqual(["DISMISSED", "PENDING"]);
      await ok(h.ana, "DELETE", home.P(`/supplies/${food.id}`));
      expect((await proposals(food.id)).map((row) => row.status)).toEqual(["DISMISSED"]);
    }
  });

  it("RF-MAS-93 a: completar el aviso propone la compra una vez, aunque se entregue dos; omitirlo, no", async () => {
    const { home, supply, buy, api } = await setup();
    const [done, skipped] = [await supply(), await supply({ name: "Pienso B" })];
    for (const row of [done, skipped]) await buy(row.id);
    const [reminder] = await pending(done.id);
    await ok(h.ana, "POST", api(`/reminders/${reminder?.id}/complete`));
    await ok(h.ana, "POST", api(`/reminders/${(await pending(skipped.id))[0]?.id}/skip`));
    const rows = (await h.outbox(home)).filter((row) => row.event.startsWith("core.reminder."));
    expect(rows).toHaveLength(2);
    for (const row of [...rows, ...rows]) await h.deliverRow(home, row);
    expect(await proposals(done.id)).toMatchObject([{ status: "PENDING" }]);
    expect(await proposals(skipped.id)).toEqual([]);
    // El repaso no lo resucita ni propone otra.
    await run(noon(3));
    expect(await proposals(done.id)).toHaveLength(1);
    expect((await h.reminders("supply", done.id)).map((row) => row.status)).toEqual(["DONE"]);
    // Se compra, y el evento del ciclo anterior llega tarde: no propone nada para el nuevo.
    await buy(done.id);
    for (const row of rows) await h.deliverRow(home, row);
    expect(await proposals(done.id)).toEqual([]);
    expect(await pending(done.id)).toMatchObject([{ dueDate: day(13) }]);
  });

  it("RF-MAS-93 b y c: «Añadir a la lista» crea la propuesta o devuelve la pendiente, y nada entra sin confirmarla", async () => {
    const { home, supply, ask, get, api } = await setup();
    const food = await supply({ restockMode: "MANUAL" });
    const first = await ask(food.id, h.carlos);
    expect(first).toEqual({ available: true, proposalId: expect.any(String), created: true });
    expect(await ask(food.id)).toEqual({ ...first, created: false });
    expect(await proposals(food.id)).toMatchObject([{ id: first.proposalId, createdByMemberId: home.carlos }]);
    const items = () => integrationDb().selectFrom("lists_item").select("name").where("householdId", "=", home.id).execute();
    expect(await items()).toEqual([]);
    const { targets } = await ok(h.ana, "GET", api("/list-proposals"));
    const listId = targets[0]?.id ?? (await ok(h.ana, "POST", api("/lists/lists"), { name: "Compra", kind: "SHOPPING" })).id;
    await ok(h.ana, "POST", api(`/list-proposals/${first.proposalId}/accept`), { listId });
    expect(await items()).toEqual([{ name: "Pienso A" }]);
    expect(await get(food.id)).toMatchObject({ pendingProposalId: null });
    await fails(h.eva, "POST", home.P(`/supplies/${food.id}/request-restock`), {}, 403);
  });

  it("RF-MAS-93 e: sin Listas no hay propuesta ni botón, el aviso llega igual y al activarla se propone", async () => {
    const { home, supply, buy, ask, get } = await setup();
    await setModule(home, "lists", false);
    const food = await supply();
    await buy(food.id);
    await run(noon(3));
    expect(await ask(food.id)).toEqual({ available: false, proposalId: null, created: false });
    expect(await get(food.id)).toMatchObject({ canRequestRestock: false, pendingProposalId: null });
    expect(await proposals(food.id)).toEqual([]);
    expect(await pending(food.id)).toMatchObject([{ dueDate: day(3) }]);
    await setModule(home, "lists", true);
    await run(noon(4));
    expect(await proposals(food.id)).toHaveLength(1);
  });

  it("RF-MAS-93 c y RNF-MAS-12: el trabajo, el evento y el botón a la vez dejan una sola propuesta", async () => {
    const { home, supply, buy, api } = await setup();
    for (const petId of [undefined, null]) {
      const food = await supply(petId === undefined ? {} : { petId });
      await buy(food.id);
      await ok(h.ana, "POST", api(`/reminders/${(await pending(food.id))[0]?.id}/complete`));
      const event = (await h.outbox(home)).findLast((row) => row.event === "core.reminder.completed");
      if (!event) throw new Error("falta el evento");
      const button = () => h.ana.send("POST", home.P(`/supplies/${food.id}/request-restock`));
      const [, , , one, two] = await Promise.all([run(noon(3)), run(noon(3)), h.deliverRow(home, event), button(), button()]);
      expect([one.status, two.status]).toEqual([200, 200]);
      const rows = await proposals(food.id);
      expect(rows).toHaveLength(1);
      expect([one.json.proposalId, two.json.proposalId]).toEqual([rows[0]?.id, rows[0]?.id]);
    }
  });

  it("RF-MAS-93 d: comprar mientras alguien confirma la propuesta, avisan otros o cambia la mascota no se interbloquea", async () => {
    const { home, petId, supply, buy, ask, api } = await setup();
    const shared = await supply({ petId: null, name: "Arena A" });
    for (let round = 0; round < 5; round += 1) {
      const food = await supply({ name: `Pienso ${round}` });
      const { proposalId } = await ask(food.id);
      const [accepted, ...others] = await Promise.all([
        h.ana.send("POST", api(`/list-proposals/${proposalId}/accept`), {}),
        h.berta.send("POST", home.P("/supply-purchases"), { supplyId: food.id, cost: { amountCents: 100 } }),
        h.carlos.send("POST", home.P("/supply-purchases"), { supplyId: shared.id }),
        h.ana.send("PUT", home.P(`/pets/${petId}/status`), { status: "LOST" }),
        run(noon(3)).then(() => ({ status: 200, text: "" })),
      ]);
      // La compra pudo retirarla antes de confirmarse.
      expect([200, 404], accepted.text).toContain(accepted.status);
      for (const reply of others) expect(reply.status, reply.text).toBeLessThan(300);
      expect((await proposals(food.id)).filter((row) => row.status === "PENDING").length).toBeLessThanOrEqual(1);
    }
    await buy(shared.id);
  });

  it("RF-MAS-07 y RF-MAS-93 d: que fallezca una mascota mientras se compra lo de todas no se interbloquea", async () => {
    const { home, supply, ask } = await setup();
    const shared = await supply({ petId: null, name: "Arena A" });
    for (let round = 0; round < 6; round += 1) {
      const petId = await h.newPet(home, { name: `Mascota ${round}` });
      const foods = [await supply({ petId }), await supply({ petId, name: "Pienso B" })];
      for (const { id } of [...foods, shared]) await ask(id);
      const replies = await Promise.all([
        h.ana.send("PUT", home.P(`/pets/${petId}/status`), { status: "DECEASED" }),
        h.berta.send("POST", home.P("/supply-purchases"), { supplyId: shared.id }),
        h.carlos.send("DELETE", home.P(`/supplies/${foods[1].id}`), {}),
      ]);
      for (const reply of replies) expect(reply.status, reply.text).toBeLessThan(300);
      expect([await proposals(foods[0].id), await proposals(shared.id)]).toEqual([[], []]);
    }
  });

  // -------------------------------------------------------------------------------------
  // La mascota deja de estar, y aislamiento

  it("RF-MAS-07 (suministros): al fallecer se desactivan los suyos sin aviso ni propuesta; los de todas siguen", async () => {
    const { home, petId, supply, buy, ask, get } = await setup();
    await h.newPet(home, { name: "Otra" });
    const [food, shared] = [await supply(), await supply({ petId: null })];
    for (const row of [food, shared]) {
      await buy(row.id);
      await ask(row.id);
    }
    await ok(h.ana, "PUT", home.P(`/pets/${petId}/status`), { status: "DECEASED" });
    expect(await get(food.id)).toMatchObject({ isActive: false, pendingProposalId: null });
    expect([await pending(food.id), await proposals(food.id)]).toEqual([[], []]);
    expect([await pending(shared.id), await proposals(shared.id)]).toMatchObject([[{}], [{ status: "PENDING" }]]);
    await fails(h.ana, "POST", home.P("/supply-purchases"), { supplyId: food.id }, 409, "PET_NOT_ACTIVE");
    await fails(h.ana, "PATCH", home.P(`/supplies/${food.id}`), { isActive: true }, 409);
    await fails(h.ana, "POST", home.P("/supplies"), { petId, ...FOOD }, 409, "PET_NOT_ACTIVE");
    await fails(h.ana, "POST", home.P(`/supplies/${food.id}/request-restock`), {}, 422);
    await run(noon(30));
    expect(await proposals(food.id)).toEqual([]);
  });

  it("RF-MAS-09 (suministros): `removeSuppliesOf` se lleva los suyos con compras, costes, avisos y propuestas, y conserva los gastos", async () => {
    const { home, petId, supply, buy, ask } = await setup();
    const [food, shared] = [await supply(), await supply({ petId: null })];
    const purchase = await buy(food.id, { cost: { amountCents: 700 } });
    const expense = await expenseOf(purchase.id);
    await ask(food.id);
    const ctx = await h.contextOf(h.ana, home);
    await ctx.db.transaction((tx) => removeSuppliesOf(ctx, tx, petId, false));
    await fails(h.ana, "GET", home.P(`/supplies/${food.id}`), undefined, 404);
    expect([await pending(food.id), await proposals(food.id), await h.costOf("supplyPurchase", purchase.id)]).toEqual([[], [], undefined]);
    expect(await integrationDb().selectFrom("expenses_expense").select("id").where("id", "=", expense?.id ?? "").execute()).toHaveLength(1);
    await ok(h.ana, "GET", home.P(`/supplies/${shared.id}`));
  });

  it("RNF-MAS-01 y RNF-MAS-02 (dieta y suministros): lo de otro hogar no existe, LIMITED solo lee y con el módulo desactivado, 404", async () => {
    const mine = await setup();
    const other = await setup();
    const [food, theirs] = [await mine.supply(), await other.supply()];
    const [purchase, diet] = [await other.buy(theirs.id), await other.diet()];
    const own = await mine.diet();
    const { P } = mine.home;
    const foreignContact = await h.newContact(other.home, "Tienda ajena", ["shop"]);
    for (const [method, url, body] of [
      ["GET", `/supplies/${theirs.id}`, undefined],
      ["PATCH", `/supplies/${theirs.id}`, { name: "X" }],
      ["DELETE", `/supplies/${theirs.id}`, {}],
      ["POST", `/supplies/${theirs.id}/request-restock`, {}],
      ["GET", `/supplies?petId=${other.petId}`, undefined],
      ["PATCH", `/supplies/${food.id}`, { petId: other.petId }],
      ["PATCH", `/supplies/${food.id}`, { shopContactId: foreignContact }],
      ["POST", "/supplies", { ...FOOD, petId: other.petId }],
      ["POST", "/supply-purchases", { supplyId: theirs.id }],
      ["GET", `/supply-purchases/${purchase.id}`, undefined],
      ["GET", `/supply-purchases?supplyId=${theirs.id}`, undefined],
      ["DELETE", `/supply-purchases/${purchase.id}`, {}],
      ["GET", `/diets/${diet.id}`, undefined],
      ["GET", `/diets?petId=${other.petId}`, undefined],
      ["PATCH", `/diets/${diet.id}`, { foodName: "X" }],
      ["PATCH", `/diets/${own.id}`, { supplyId: theirs.id }],
      ["DELETE", `/diets/${diet.id}`, {}],
      ["POST", "/diets", { petId: other.petId, foodName: "X", foodType: "DRY" }],
    ] as const) {
      const reply = await h.ana.send(method, P(url), body);
      expect(reply.status, `${method} ${url}: ${reply.text}`).toBe(404);
    }
    const writes = [
      ["POST", "/supplies", { ...FOOD }],
      ["PATCH", `/supplies/${food.id}`, { name: "X" }],
      ["DELETE", `/supplies/${food.id}`, {}],
      ["POST", `/supplies/${food.id}/request-restock`, {}],
      ["POST", "/supply-purchases", { supplyId: food.id }],
      ["DELETE", `/supply-purchases/${createId()}`, {}],
      ["POST", "/diets", { petId: mine.petId, foodName: "X", foodType: "DRY" }],
      ["PATCH", `/diets/${own.id}`, { foodName: "X" }],
      ["DELETE", `/diets/${own.id}`, {}],
    ] as const;
    for (const [method, url, body] of writes) await fails(h.eva, method, P(url), body, 403);
    await setModule(mine.home, "pets", false);
    for (const [method, url, body] of writes) await fails(h.ana, method, P(url), body, 404);
    expect(await other.get(theirs.id)).toMatchObject({ name: "Pienso A", lastPurchasedOn: today });
  });
});
