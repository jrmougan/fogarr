import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { ALL_TABLES } from "@/core/db/tables";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";

// Borrado definitivo de una mascota (docs/spec/04-mascotas.md, RF-MAS-09) contra PostgreSQL REAL: se mira
// tabla por tabla que no quede nada suyo ni se toque lo de otra mascota ni lo de otro hogar.

/** Las del módulo. Una tabla nueva entra sola. */
const TABLES = ALL_TABLES.filter((name) => name.startsWith("pets_"));

describe.skipIf(!integrationDatabaseAvailable())("mascotas: borrado definitivo (PostgreSQL)", () => {
  let h: PetsHarness;
  beforeAll(async () => {
    h = await startPetsHarness("fogarr_pets_removal");
  });
  afterAll(() => h?.stop());

  const db = integrationDb;
  const DAILY = [1, 2, 3, 4, 5, 6, 7];
  const today = todayIn("Europe/Madrid", new Date());
  const day = (days: number) => addToPlainDate(today, { days });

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
  const api = (home: Home, rest: string) => `/api/v1/households/${home.id}${rest}`;
  const remove = (home: Home, petId: string, body: object = {}, user = h.ana) => user.send("DELETE", home.P(`/pets/${petId}`), { confirmName: "Nube", ...body });
  const expenses = (home: Home) => db().selectFrom("expenses_expense").select(["id", "amountCents", "originId"]).where("householdId", "=", home.id).orderBy("amountCents").execute();

  /** Un documento del archivador, que caduca y por tanto avisa. */
  const paper = (home: Home, entityType: string, entityId: string) =>
    ok(h.ana, "POST", api(home, "/documents"), { title: "Papel B", kind: "pets.license", subject: { moduleId: "pets", entityType, entityId }, expiresOn: day(100) });

  let turn = 0;
  /** Una mascota con algo en todas las tablas, con ficheros, avisos, turnos, documentos y gastos. */
  async function full(home: Home, name = "Nube") {
    // Las subidas tienen un límite por persona y minuto: se reparten.
    const file = () => [h.ana, h.berta, h.carlos][(turn += 1) % 3]!.upload(home);
    const petId = await h.newPet(home, { name });
    const post = async (rest: string, body: object) => ok(h.ana, "POST", home.P(rest), { petId, ...body });
    await post("/weights", { weightGrams: 10_000 });
    const plan = await post("/care-plans", { kind: "VACCINATION", name: "Vacuna A", intervalValue: 1, intervalUnit: "YEAR" });
    const vaccination = await post("/vaccinations", { administeredOn: today, name: "Vacuna A", carePlanId: plan.id, documentAttachmentIds: [await file()] });
    const deworming = await post("/dewormings", { type: "EXTERNAL" });
    const medication = await post("/medications", { name: "Pastilla A", schedule: "DAILY_TIMES", timesOfDay: ["08:00", "20:00"] });
    await ok(h.ana, "POST", home.P("/medication-doses"), { medicationId: medication.id, scheduledAt: null, status: "GIVEN" });
    const visit = await post("/visits", { status: "COMPLETED", visitDate: today, followUpDate: day(20), invoiceAttachmentIds: [await file()], cost: { amountCents: 1_000 } });
    const appointment = await post("/visits", { status: "SCHEDULED", visitDate: day(5) });
    const task = await post("/care-tasks", { kind: "WALK", title: "Paseo", daysOfWeek: DAILY, timesOfDay: ["08:00"], assignment: "ROTATION", rotation: { mode: "DAY", anchorDate: today, memberIds: [home.ana, home.carlos] } });
    const fixed = await post("/care-tasks", { kind: "WALK", title: "Paseo B", daysOfWeek: DAILY, timesOfDay: ["09:00"], assignment: "FIXED", assigneeMemberIds: [home.carlos] });
    await ok(h.ana, "POST", home.P("/care-logs"), { careTaskId: task.id, forDate: today, slot: "08:00", status: "DONE" });
    await ok(h.ana, "POST", home.P("/care-logs"), { petId, kind: "WALK", status: "DONE" });
    const supply = await post("/supplies", { name: "Pienso A", category: "FOOD", packageQuantity: 3_000, packageUnit: "GRAM", dailyConsumption: 300, restockMode: "ESTIMATED" });
    await post("/diets", { foodName: "Pienso A", foodType: "DRY", supplyId: supply.id });
    const purchase = await ok(h.ana, "POST", home.P("/supply-purchases"), { supplyId: supply.id, receiptAttachmentIds: [await file()], cost: { amountCents: 2_000 } });
    await ok(h.ana, "POST", home.P(`/supplies/${supply.id}/request-restock`));
    const policy = await ok(h.ana, "POST", home.P("/insurance-policies"), { insurerName: "Aseguradora A", type: "HEALTH", petIds: [petId], renewalDate: day(50), documentAttachmentIds: [await file()] });
    const service = await post("/service-records", { kind: "GROOMING", title: "Servicio A", receiptAttachmentIds: [await file()], cost: { amountCents: 3_000 } });
    const premium = await ok(h.ana, "POST", home.P("/service-records"), { policyId: policy.id, kind: "INSURANCE_PREMIUM", title: "Prima", cost: { amountCents: 4_000 } });
    const document = await ok(h.ana, "POST", api(home, "/documents"), { title: "Papel A", kind: "pets.insurancePolicy", subject: { moduleId: "pets", entityType: "pet", entityId: petId }, expiresOn: day(100), attachmentIds: [await file()] });
    // Todo lo que admite adjuntos admite también papeles del archivador.
    const papers = [];
    for (const [entityType, row] of [["vetVisit", visit], ["vaccination", vaccination], ["supplyPurchase", purchase], ["insurancePolicy", policy], ["serviceRecord", service], ["serviceRecord", premium]] as const) papers.push(await paper(home, entityType, row.id));
    const ids = [petId, ...[plan, vaccination, deworming, medication, visit, appointment, task, fixed, supply, purchase, policy, service, premium, document, ...papers].map((row) => String(row.id))];
    return { petId, ids, policyIds: [String(policy.id), ...papers.filter((row) => row.subject.entityId === policy.id).map((row) => String(row.id))], policyId: String(policy.id) };
  }

  /** Lo que queda en cada tabla que nombre a la mascota o a algo suyo. */
  async function leftovers(home: Home, { petId, ids }: { petId: string; ids: string[] }) {
    const left: Record<string, number> = {};
    const note = (table: string, rows: unknown[]) => rows.length > 0 && (left[table] = rows.length);
    for (const table of TABLES) {
      const rows = (await db().selectFrom(table).selectAll().where("householdId", "=", home.id).execute()) as Array<Record<string, unknown>>;
      note(table, rows.filter((row) => row["petId"] === petId || Object.values(row).some((value) => typeof value === "string" && ids.includes(value))));
    }
    note("core_cost", await db().selectFrom("core_cost").select("id").where((eb) => eb.or([eb("subjectId", "in", ids), eb("sourceId", "in", ids)])).execute());
    note("core_reminder", await db().selectFrom("core_reminder").select("id").where("status", "in", ["PENDING", "UNCONFIRMED"]).where("refId", "in", ids).execute());
    note("core_rotation", await db().selectFrom("core_rotation").select("id").where("refId", "in", ids).execute());
    note("core_document", await db().selectFrom("core_document").select("id").where((eb) => eb.or([eb("subjectId", "in", ids), eb("id", "in", ids)])).execute());
    note("core_attachment_link", await db().selectFrom("core_attachment_link").select("id").where("refId", "in", ids).execute());
    note("core_list_proposal", await db().selectFrom("core_list_proposal").select("id").where("status", "=", "PENDING").where("sourceId", "in", ids).execute());
    return left;
  }

  it("RF-MAS-09 c: no queda nada suyo en ninguna tabla, y otra mascota y otro hogar no cambian", async () => {
    const [home, elsewhere] = [await h.newHome(), await h.newHome()];
    const [gone, stays, far] = [await full(home), await full(home, "Sol"), await full(elsewhere)];
    const before = [await leftovers(home, stays), await leftovers(elsewhere, far)];
    // Que la prueba mira de verdad: la mascota completa tiene algo en todas las tablas.
    expect(Object.keys(await leftovers(home, gone)).sort()).toEqual([...TABLES, "core_attachment_link", "core_cost", "core_document", "core_list_proposal", "core_reminder", "core_rotation"].sort());

    // Antes de borrar se dice cuántos documentos se van, los de sus registros incluidos.
    const papers = await db().selectFrom("core_document").select("id").where("householdId", "=", home.id).where("subjectId", "in", [gone.petId, ...gone.ids]).execute();
    expect(papers.length).toBeGreaterThan(1);
    expect(await ok(h.ana, "GET", home.P(`/pets/${gone.petId}`))).toMatchObject({ documentCount: papers.length, expenseDocumentCount: 0 });
    expect(await ok(h.eva, "GET", home.P(`/pets/${gone.petId}`))).toMatchObject({ documentCount: 0 });

    const reply = await remove(home, gone.petId, { deleteExpenses: true });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.json).toEqual({ id: gone.petId, deleted: true });
    expect(await leftovers(home, gone)).toEqual({});
    expect([await leftovers(home, stays), await leftovers(elsewhere, far)]).toEqual(before);
    expect((await expenses(home)).map((row) => row.amountCents)).toEqual([1_000, 2_000, 3_000, 4_000]);
    expect((await expenses(home)).every((row) => row.originId !== null && stays.ids.includes(row.originId))).toBe(true);
    await fails(h.ana, "GET", home.P(`/pets/${gone.petId}`), {}, 404);
    const activity = await h.activity(home, "pets.pet.deleted");
    expect(activity).toHaveLength(1);
    expect(JSON.stringify(activity)).not.toContain("Nube");
    // Los sucesos que quedaban por entregar no fallan ni resucitan nada.
    await h.deliver(home);
    expect(await leftovers(home, gone)).toEqual({});
    expect((await remove(home, gone.petId)).status).toBe(404);
  });

  it("RF-MAS-09 c (gastos): se conservan por defecto y los liquidados no se borran nunca", async () => {
    const service = (home: Home, petId: string, amountCents: number) => ok(h.ana, "POST", home.P("/service-records"), { petId, kind: "GROOMING", title: "Servicio A", cost: { amountCents } });
    const kept = await h.newHome();
    const first = await h.newPet(kept);
    await service(kept, first, 1_000);
    expect((await remove(kept, first)).status).toBe(200);
    expect(await expenses(kept)).toEqual([{ id: expect.any(String), amountCents: 1_000, originId: null }]);

    const home = await h.newHome();
    const petId = await h.newPet(home);
    await service(home, petId, 1_000);
    await ok(h.ana, "POST", api(home, "/expenses/settlements"), { fromMemberId: home.carlos, toMemberId: home.ana, amountCents: 100 });
    await service(home, petId, 2_000);
    const expense = await ok(h.ana, "POST", api(home, "/expenses/expenses"), { description: "Cosa A", amountCents: 7_000, date: today });
    await ok(h.ana, "POST", api(home, "/costs/allocate"), { expenseId: expense.id, subject: { moduleId: "pets", entityType: "pet", entityId: petId } });
    expect((await remove(home, petId, { deleteExpenses: true })).status).toBe(200);
    // El liquidado y el que ya existía en Gastos se quedan, sueltos.
    expect((await expenses(home)).map((row) => [row.amountCents, row.originId])).toEqual([[1_000, null], [7_000, null]]);
    expect(await db().selectFrom("core_cost").select("id").where("householdId", "=", home.id).execute()).toEqual([]);
  });

  it("RF-MAS-09 a y b: solo ADMIN, con el nombre exacto y en su hogar; también una que ya no está", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    for (const user of [h.carlos, h.eva]) {
      expect((await remove(home, petId, {}, user)).status).toBe(403);
      expect((await ok(user, "GET", home.P(`/pets/${petId}`))).canDelete).toBe(false);
    }
    expect((await ok(h.berta, "GET", home.P(`/pets/${petId}`))).canDelete).toBe(true);
    for (const confirmName of ["nube", "Nub", "Nube 2"]) await fails(h.ana, "DELETE", home.P(`/pets/${petId}`), { confirmName }, 422, "CONFIRM_NAME_MISMATCH");
    expect((await remove(await h.newHome(), petId)).status).toBe(404);
    await ok(h.ana, "PUT", home.P(`/pets/${petId}/status`), { status: "DECEASED" });
    expect((await remove(home, petId, { confirmName: " Nube " }, h.berta)).status).toBe(200);
  });

  it("RF-MAS-09 c (pólizas compartidas): la que cubre a otras sigue, con su pago y su aviso, sin la borrada", async () => {
    const home = await h.newHome();
    const [petId, second] = [await h.newPet(home), await h.newPet(home, { name: "Sol" })];
    const policy = await ok(h.ana, "POST", home.P("/insurance-policies"), { insurerName: "Aseguradora A", type: "HEALTH", petIds: [petId, second], renewalDate: day(50) });
    const payment = await ok(h.ana, "POST", home.P("/service-records"), { policyId: policy.id, kind: "INSURANCE_PREMIUM", title: "Prima", cost: { amountCents: 4_000 } });
    expect((await remove(home, petId, { deleteExpenses: true })).status).toBe(200);
    expect((await ok(h.ana, "GET", home.P(`/insurance-policies/${policy.id}`))).pets).toEqual([{ id: second, name: "Sol" }]);
    expect(await ok(h.ana, "GET", home.P(`/service-records/${payment.id}`))).toMatchObject({ cost: { amountCents: 4_000 } });
    const pending = async () => (await h.reminders("insurancePolicy", policy.id)).filter((reminder) => reminder.status === "PENDING").length;
    expect(await pending()).toBe(1);

    // La última de casa: la rutina de todas deja de avisar.
    const task = await ok(h.ana, "POST", home.P("/care-tasks"), { petId: null, kind: "WALK", title: "Rutina A", daysOfWeek: DAILY, timesOfDay: ["08:00"] });
    expect((await h.reminders("careTask", task.id)).filter((reminder) => reminder.status === "PENDING")).toHaveLength(1);
    expect((await remove(home, second, { confirmName: "Sol" })).status).toBe(200);
    expect(await pending()).toBe(0);
    expect((await h.reminders("careTask", task.id)).filter((reminder) => reminder.status === "PENDING")).toEqual([]);
  });

  it("RF-NUC-167 (al borrar un registro): una póliza, un servicio, una compra y un suministro se llevan sus documentos y sus avisos", async () => {
    const home = await h.newHome();
    const [petId, second] = [await h.newPet(home), await h.newPet(home, { name: "Sol" })];
    const service = (body: object) => ok(h.ana, "POST", home.P("/service-records"), { title: "Servicio A", ...body });
    const policy = await ok(h.ana, "POST", home.P("/insurance-policies"), { insurerName: "Aseguradora A", type: "HEALTH", petIds: [petId, second] });
    const [shared, own] = [await service({ kind: "INSURANCE_PREMIUM", policyId: policy.id }), await service({ kind: "GROOMING", petId })];
    const supply = await ok(h.ana, "POST", home.P("/supplies"), { petId, name: "Pienso A", category: "FOOD", packageUnit: "GRAM", restockMode: "MANUAL" });
    const [first, last] = [await ok(h.ana, "POST", home.P("/supply-purchases"), { supplyId: supply.id }), await ok(h.ana, "POST", home.P("/supply-purchases"), { supplyId: supply.id })];
    for (const [type, id] of [["insurancePolicy", policy.id], ["serviceRecord", shared.id], ["serviceRecord", own.id], ["supplyPurchase", first.id], ["supplyPurchase", last.id]]) await paper(home, type as string, id);
    const left = async () => {
      const documents = await db().selectFrom("core_document").select("id").where("householdId", "=", home.id).execute();
      const reminders = await db().selectFrom("core_reminder").select("id").where("householdId", "=", home.id).where("kind", "=", "core.document.expiry").where("status", "=", "PENDING").execute();
      return [documents.length, reminders.length];
    };
    expect(await left()).toEqual([5, 5]);
    for (const [rest, count] of [[`/insurance-policies/${policy.id}`, 3], [`/service-records/${own.id}`, 2], [`/supply-purchases/${first.id}`, 1], [`/supplies/${supply.id}`, 0]] as const) {
      await ok(h.ana, "DELETE", home.P(rest));
      expect(await left()).toEqual([count, count]);
    }
  });

  it("RF-MAS-09 (a la vez): dos borrados con altas y ediciones simultáneas acaban sin huérfanos ni bloqueos mutuos", async () => {
    const home = await h.newHome();
    const gone = await full(home);
    const second = await h.newPet(home, { name: "Sol" });
    const linked = await expenses(home);
    const replies = await Promise.all([
      remove(home, gone.petId, { deleteExpenses: true }),
      remove(home, gone.petId, { deleteExpenses: true }),
      ...linked.map((row) => h.ana.send("PATCH", api(home, `/expenses/expenses/${row.id}`), { amountCents: row.amountCents + 5 })),
      h.ana.send("PATCH", home.P(`/insurance-policies/${gone.policyId}`), { petIds: [gone.petId, second] }),
      h.ana.send("POST", home.P("/service-records"), { petId: gone.petId, kind: "GROOMING", title: "Servicio B", cost: { amountCents: 100 } }),
      h.ana.send("POST", home.P(`/insurance-policies/${gone.policyId}/renew`), {}),
    ]);
    expect(replies.slice(0, 2).map((reply) => reply.status).sort()).toEqual([200, 404]);
    expect(replies.filter((reply) => reply.status >= 500).map((reply) => reply.text)).toEqual([]);
    // La póliza puede haber pasado a cubrir también a la otra antes del borrado: entonces se queda, con su papel.
    expect(await leftovers(home, { ...gone, ids: gone.ids.filter((id) => !gone.policyIds.includes(id)) })).toEqual({});
  });
});
