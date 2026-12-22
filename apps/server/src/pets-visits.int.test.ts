import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, zonedInstant } from "@fogarr/core/lib/dates";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";

// Visitas al veterinario y su coste contra PostgreSQL REAL (docs/spec/04-mascotas.md, apartados 3.5 y
// 3.10). Cada prueba trabaja en un hogar nuevo.

describe.skipIf(!integrationDatabaseAvailable())("mascotas: visitas y costes (PostgreSQL)", () => {
  let h: PetsHarness;
  beforeAll(async () => {
    h = await startPetsHarness("fogarr_pets_visits");
  });
  afterAll(() => h?.stop());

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
  async function setup() {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    return {
      home,
      petId,
      schedule: (body: object = {}, user = h.ana) => ok(user, "POST", home.P("/visits"), { petId, status: "SCHEDULED", visitDate: day(10), ...body }),
      done: (body: object = {}, user = h.ana) => ok(user, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: today, ...body }),
      patch: (id: string, body: object, user = h.ana) => ok(user, "PATCH", home.P(`/visits/${id}`), body),
    };
  }
  const pending = async (id: string) => (await h.reminders("vetVisit", id)).filter((reminder) => reminder.status === "PENDING");
  const expenseOf = async (visitId: string) => {
    const cost = await h.costOf("vetVisit", visitId);
    return integrationDb().selectFrom("expenses_expense").select(["id", "amountCents", "date", "description"]).where("id", "=", cost?.providerRefId ?? "").executeTakeFirst();
  };
  const settling = (home: Home) => integrationDb().updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", home.id).execute();

  it("RF-MAS-50: una cita avisa un día antes y, con hora, también dos horas antes; moverla mueve su único aviso y cancelarla lo quita", async () => {
    const { home, schedule, patch } = await setup();
    const visit = await schedule({ startTime: "17:30", reason: "ILLNESS", reasonText: "Motivo A" });
    expect(visit).toMatchObject({ status: "SCHEDULED", visitDate: day(10), startTime: "17:30", startsAt: zonedInstant(day(10), "17:30", "Europe/Madrid").toISOString(), cost: null, records: [] });
    expect(await pending(visit.id)).toMatchObject([{ dedupeKey: `pets:vetVisit:${visit.id}`, dueAt: zonedInstant(day(10), "17:30", "Europe/Madrid"), leadTimes: [1_440, 120] }]);
    // Al cambiar solo el día se conserva la hora de pared.
    expect(await patch(visit.id, { visitDate: day(120) })).toMatchObject({ startTime: "17:30", startsAt: zonedInstant(day(120), "17:30", "Europe/Madrid").toISOString() });
    expect(await pending(visit.id)).toMatchObject([{ dueAt: zonedInstant(day(120), "17:30", "Europe/Madrid") }]);
    await patch(visit.id, { startTime: null });
    expect(await pending(visit.id)).toMatchObject([{ dueAt: null, dueDate: day(120), leadTimes: [1_440] }]);
    expect(JSON.stringify(await h.reminders("vetVisit", visit.id))).not.toContain("Motivo A");

    expect(await ok(h.ana, "POST", home.P(`/visits/${visit.id}/cancel`))).toMatchObject({ status: "CANCELLED" });
    expect(await pending(visit.id)).toEqual([]);
    await fails(h.ana, "POST", home.P(`/visits/${visit.id}/cancel`), {}, 409, "PET_VISIT_ALREADY_COMPLETED");
    await fails(h.ana, "POST", home.P(`/visits/${visit.id}/complete`), {}, 409, "PET_VISIT_ALREADY_COMPLETED");
    expect(JSON.stringify(await h.activity(home, "pets.vetVisit.scheduled"))).not.toMatch(/Motivo A|ILLNESS/);
  });

  it("RF-MAS-51 c y d: completar convierte la misma visita, cierra su aviso y cumple su pauta; de dos a la vez, una gana", async () => {
    const { home, petId, schedule } = await setup();
    const plan = await ok(h.ana, "POST", home.P("/care-plans"), { petId, kind: "CHECKUP", name: "Pauta A", intervalValue: 1, intervalUnit: "YEAR" });
    const visit = await schedule({ carePlanId: plan.id, startTime: "10:00" });
    expect(await ok(h.ana, "GET", home.P(`/care-plans/${plan.id}`))).toMatchObject({ lastDoneOn: null });
    const body = { diagnosis: "Diagnóstico A", weightGrams: 12_300 };
    const both = await Promise.all([1, 2].map(() => h.ana.send("POST", home.P(`/visits/${visit.id}/complete`), body)));
    expect(both.map((reply) => reply.status).sort()).toEqual([200, 409]);
    // La cita era dentro de diez días: fue hoy, sin la hora prevista.
    expect(await ok(h.ana, "GET", home.P(`/visits/${visit.id}`))).toMatchObject({ status: "COMPLETED", visitDate: today, startTime: null, diagnosis: "Diagnóstico A", weightGrams: 12_300, carePlanName: "Pauta A" });
    expect((await ok(h.ana, "GET", home.P("/visits"))).items).toHaveLength(1);
    expect((await h.reminders("vetVisit", visit.id)).map((reminder) => reminder.status)).toEqual(["DONE"]);
    expect(await ok(h.ana, "GET", home.P(`/care-plans/${plan.id}`))).toMatchObject({ lastDoneOn: today });
    const events = await h.activity(home, "pets.vetVisit.completed");
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("Diagnóstico A");
  });

  it("RF-MAS-51 a: diagnóstico, peso, coste y revisión son de una visita hecha, que no puede ser futura", async () => {
    const { home, petId, schedule } = await setup();
    const visit = await schedule();
    for (const extra of [{ diagnosis: "X" }, { weightGrams: 100 }, { cost: { amountCents: 100 } }, { followUpDate: day(20) }]) {
      await fails(h.ana, "POST", home.P("/visits"), { petId, status: "SCHEDULED", visitDate: day(1), ...extra }, 422);
      await fails(h.ana, "PATCH", home.P(`/visits/${visit.id}`), extra, 422);
    }
    await fails(h.ana, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: day(5) }, 422);
    await fails(h.ana, "POST", home.P(`/visits/${visit.id}/complete`), { visitDate: day(5) }, 422);
    await fails(h.ana, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: today, followUpDate: day(-3) }, 422);
    expect(await pending(visit.id)).toHaveLength(1);
  });

  it("RF-MAS-06 c: el peso de la visita es UN pesaje, que cambia y se borra con ella", async () => {
    const { home, petId, done, patch } = await setup();
    const visit = await done({ weightGrams: 9_000, visitDate: day(-2) });
    const weights = async () => (await ok(h.ana, "GET", home.P(`/weights?petId=${petId}`))).items;
    expect(await weights()).toMatchObject([{ weightGrams: 9_000, measuredOn: day(-2), visitId: visit.id, canDelete: false }]);
    await fails(h.ana, "DELETE", home.P(`/weights/${(await weights())[0].id}`), {}, 422);
    await patch(visit.id, { weightGrams: 9_500, visitDate: day(-1) });
    expect(await weights()).toMatchObject([{ weightGrams: 9_500, measuredOn: day(-1) }]);
    await patch(visit.id, { weightGrams: null });
    expect(await weights()).toEqual([]);
    await patch(visit.id, { weightGrams: 9_600 });
    await ok(h.ana, "DELETE", home.P(`/visits/${visit.id}`));
    expect(await weights()).toEqual([]);
  });

  it("RF-MAS-52: «volver el…» avisa una semana y un día antes, se mueve, se quita y se va con la visita", async () => {
    const { home, done, patch } = await setup();
    const visit = await done({ followUpDate: day(40) });
    expect(await pending(visit.id)).toMatchObject([{ kind: "pets.vetVisit.followUp", dueDate: day(40), leadTimes: [10_080, 1_440] }]);
    await patch(visit.id, { followUpDate: day(50) });
    expect(await pending(visit.id)).toMatchObject([{ dueDate: day(50) }]);
    await patch(visit.id, { followUpDate: null });
    expect(await pending(visit.id)).toEqual([]);
    await patch(visit.id, { followUpDate: day(50) });
    expect(await pending(visit.id)).toHaveLength(1);
    await ok(h.ana, "DELETE", home.P(`/visits/${visit.id}`));
    expect(await pending(visit.id)).toEqual([]);
    // Del historial: ya pasó, no avisa.
    expect(await pending((await done({ visitDate: day(-300), followUpDate: day(-200) })).id)).toEqual([]);
  });

  it("RF-MAS-51 b: lo registrado en la visita queda enlazado, y se conserva al borrarla", async () => {
    const { home, petId, done } = await setup();
    const visit = await done();
    const vaccination = await ok(h.ana, "POST", home.P("/vaccinations"), { petId, name: "Vacuna A", visitId: visit.id });
    const deworming = await ok(h.ana, "POST", home.P("/dewormings"), { petId, type: "INTERNAL", visitId: visit.id });
    expect((await ok(h.ana, "GET", home.P(`/visits/${visit.id}`))).records).toMatchObject([
      { kind: "VACCINATION", id: vaccination.id, title: "Vacuna A", path: `/pets/${petId}?tab=health&record=${vaccination.id}` },
      { kind: "DEWORMING", id: deworming.id, title: "Desparasitación interna" },
    ]);
    const other = await h.newPet(home, { name: "Otra" });
    await fails(h.ana, "POST", home.P("/vaccinations"), { petId: other, name: "Vacuna A", visitId: visit.id }, 404);
    await ok(h.ana, "DELETE", home.P(`/visits/${visit.id}`));
    expect(await ok(h.ana, "GET", home.P(`/vaccinations/${vaccination.id}`))).toMatchObject({ visitId: null });
  });

  it("RF-MAS-110 a, b y c: el coste crea un gasto genérico al que solo pasa la factura", async () => {
    const { home, done } = await setup();
    const [report, invoice] = [await h.ana.upload(home), await h.ana.upload(home)];
    const visit = await done({ reason: "SURGERY", reasonText: "Motivo A", diagnosis: "Diagnóstico A", documentAttachmentIds: [report], invoiceAttachmentIds: [invoice], cost: { amountCents: 8_050, paidByMemberId: home.berta } });
    expect(visit).toMatchObject({ documentAttachmentIds: [report], invoiceAttachmentIds: [invoice], cost: { amountCents: 8_050, date: today, status: "LINKED", paidByMemberId: home.berta, description: "Veterinario · Nube", categoryHint: "pets" } });
    const expense = await expenseOf(visit.id);
    expect(expense).toMatchObject({ amountCents: 8_050, date: today });
    expect(JSON.stringify([expense, await h.costOf("vetVisit", visit.id)])).not.toMatch(/Motivo A|Diagnóstico A|SURGERY/);
    const links = await integrationDb().selectFrom("core_attachment_link").select("attachmentId").where("refModule", "=", "expenses").where("refId", "=", expense?.id ?? "").execute();
    expect(links.map((link) => link.attachmentId)).toEqual([invoice]);
  });

  it("RF-MAS-110 d: corregir el gasto se ve en la visita; editar otra cosa no toca el coste, y la fecha lo arrastra", async () => {
    const { home, done, patch } = await setup();
    const visit = await done({ visitDate: day(-6), cost: { amountCents: 1_000 } });
    const stamp = async () => (await h.costOf("vetVisit", visit.id))?.updatedAt.getTime();
    const before = await stamp();
    await patch(visit.id, { notes: "Nota" });
    expect(await stamp()).toBe(before);
    await patch(visit.id, { visitDate: day(-4) });
    expect(await expenseOf(visit.id)).toMatchObject({ date: day(-4), amountCents: 1_000 });
    await patch(visit.id, { cost: { amountCents: 1_500, date: day(-2) } });
    // El coste ya tiene su propia fecha: no sigue a la visita.
    await patch(visit.id, { visitDate: day(-5) });
    expect(await expenseOf(visit.id)).toMatchObject({ date: day(-2), amountCents: 1_500 });

    const expense = await expenseOf(visit.id);
    const current = await ok(h.ana, "GET", `/api/v1/households/${home.id}/expenses/expenses/${expense?.id}`);
    await ok(h.ana, "PATCH", `/api/v1/households/${home.id}/expenses/expenses/${expense?.id}`, { amountCents: 1_700, expectedUpdatedAt: current.updatedAt });
    expect((await ok(h.ana, "GET", home.P(`/visits/${visit.id}`))).cost).toMatchObject({ amountCents: 1_700 });
  });

  it("RF-MAS-110 c y e, RF-MAS-34 (ajuste): sin gasto si se pide, si lo dicen los ajustes o si el hogar está saldando", async () => {
    const { home, done, patch } = await setup();
    expect((await done({ cost: { amountCents: 100, createExpense: false } })).cost).toMatchObject({ status: "UNLINKED" });
    await ok(h.ana, "PATCH", home.P("/settings"), { createExpenseByDefault: false });
    const later = await done({ cost: { amountCents: 200 } });
    expect(later.cost.status).toBe("UNLINKED");
    // Se pasa después a Gastos sin cambiar nada más.
    expect((await patch(later.id, { cost: { amountCents: 200, createExpense: true } })).cost.status).toBe("LINKED");
    await ok(h.ana, "PATCH", home.P("/settings"), { createExpenseByDefault: true });
    await settling(home);
    expect((await done({ cost: { amountCents: 300 } })).cost).toMatchObject({ status: "UNLINKED", amountCents: 300, warning: { code: "COST_NOT_LINKED" } });
    await fails(h.ana, "PATCH", home.P(`/visits/${later.id}`), { notes: "No se guarda", cost: { amountCents: 999 } }, 409, "COST_LOCKED_SETTLING");
    expect(await ok(h.ana, "GET", home.P(`/visits/${later.id}`))).toMatchObject({ notes: null, cost: { amountCents: 200 } });
  });

  it("RF-MAS-115: `cost: null` quita coste y gasto; al borrar la visita se elige si se conserva el gasto", async () => {
    const { home, done, patch } = await setup();
    const visit = await done({ cost: { amountCents: 500 } });
    expect(await patch(visit.id, { cost: null })).toMatchObject({ cost: null });
    expect(await h.costOf("vetVisit", visit.id)).toBeUndefined();
    const kept = await done({ cost: { amountCents: 600 } });
    const gone = await done({ cost: { amountCents: 700 } });
    const [keptExpense, goneExpense] = [await expenseOf(kept.id), await expenseOf(gone.id)];
    await ok(h.ana, "DELETE", home.P(`/visits/${kept.id}`), { deleteExpense: false });
    await ok(h.ana, "DELETE", home.P(`/visits/${gone.id}`), { deleteExpense: true });
    const alive = async (id: string | undefined) => (await integrationDb().selectFrom("expenses_expense").select("id").where("id", "=", id ?? "").execute()).length;
    expect([await alive(keptExpense?.id), await alive(goneExpense?.id)]).toEqual([1, 0]);
    expect([await h.costOf("vetVisit", kept.id), await h.costOf("vetVisit", gone.id)]).toEqual([undefined, undefined]);
  });

  it("RF-NUC-167 (al borrar su registro): borrar una visita o una vacuna se lleva sus documentos del archivador", async () => {
    const { home, petId, done } = await setup();
    const visit = await done({});
    const vaccination = await ok(h.ana, "POST", home.P("/vaccinations"), { petId, name: "Vacuna A", administeredOn: today });
    const file = async (entityType: string, entityId: string) =>
      (await ok(h.ana, "POST", `/api/v1/households/${home.id}/documents`, { title: "Papel A", kind: "pets.labResult", subject: { moduleId: "pets", entityType, entityId }, expiresOn: day(15) })).id;
    const [ofVisit, ofVaccination, ofPet] = [await file("vetVisit", visit.id), await file("vaccination", vaccination.id), await file("pet", petId)];
    // Se dice antes cuántos son, y solo a quien puede borrarla.
    expect((await ok(h.ana, "GET", home.P(`/visits/${visit.id}`))).documentCount).toBe(1);
    expect((await ok(h.eva, "GET", home.P(`/visits/${visit.id}`))).documentCount).toBe(0);
    expect((await ok(h.ana, "GET", home.P(`/vaccinations?petId=${petId}`))).items).toMatchObject([{ documentCount: 1 }]);
    await ok(h.ana, "DELETE", home.P(`/visits/${visit.id}`));
    await ok(h.ana, "DELETE", home.P(`/vaccinations/${vaccination.id}`));
    const left = await integrationDb().selectFrom("core_document").select("id").where("id", "in", [ofVisit, ofVaccination, ofPet]).execute();
    expect(left).toEqual([{ id: ofPet }]);
  });

  it("RF-MAS-110 (permisos): sin `pets.cost.read` el coste no se ve ni se escribe", async () => {
    const { home, petId, done } = await setup();
    const visit = await done({ cost: { amountCents: 500 } });
    expect((await ok(h.eva, "GET", home.P(`/visits/${visit.id}`))).cost).toBeNull();
    // Hoy ningún rol escribe visitas sin ver los costes: se comprueba quitando ese permiso al contexto.
    const { createVisit, updateVisit } = await import("@/modules/pets/server/visits.service");
    const full = await h.contextOf(h.carlos, home);
    const ctx = { ...full, can: (permission: string) => permission !== "pets.cost.read" && full.can(permission), denial: (permission: string) => (permission === "pets.cost.read" ? ("role" as const) : full.denial(permission)) };
    await expect(createVisit(ctx, { householdId: home.id, petId, status: "COMPLETED", visitDate: today, cost: { amountCents: 1 } }, h.t)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateVisit(ctx, { householdId: home.id, visitId: visit.id, cost: null }, h.t)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await updateVisit(ctx, { householdId: home.id, visitId: visit.id, notes: "Nota" }, h.t)).toMatchObject({ notes: "Nota", cost: null });
    expect(await h.costOf("vetVisit", visit.id)).toMatchObject({ amountCents: 500 });
  });

  it("RF-MAS-113 y RF-MAS-116: el total suma visitas y gastos imputados, y el desglose lo cuadra al céntimo", async () => {
    const { home, petId, done } = await setup();
    const api = (rest: string) => `/api/v1/households/${home.id}${rest}`;
    await done({ cost: { amountCents: 1_001 } });
    await done({ visitDate: day(-500), cost: { amountCents: 5_000 } });
    const targets = await ok(h.ana, "GET", api("/costs/targets?query=nub"));
    expect(JSON.stringify(targets)).toContain(petId);
    const expense = await ok(h.ana, "POST", api("/expenses/expenses"), { description: "Gasto A", amountCents: 333, date: today, paidByMemberId: home.ana, split: { strategy: "EQUAL", participants: [{ memberId: home.ana }] } });
    await ok(h.ana, "POST", api("/costs/allocate"), { expenseId: expense.id, subject: { moduleId: "pets", entityType: "pet", entityId: petId } });

    const costs = (query = "") => ok(h.carlos, "GET", home.P(`/pets/${petId}/costs${query}`));
    expect(await costs()).toEqual({ currency: "EUR", from: null, to: null, totalCents: 6_334, yearToDateCents: 1_334, last12MonthsCents: 1_334, byOrigin: [{ origin: "VET", amountCents: 6_001 }, { origin: "ALLOCATED", amountCents: 333 }] });
    expect(await costs(`?from=${day(-600)}&to=${day(-400)}`)).toMatchObject({ totalCents: 5_000, byOrigin: [{ origin: "VET", amountCents: 5_000 }] });
    await fails(h.ana, "GET", home.P(`/pets/${petId}/costs?from=${today}&to=${day(-1)}`), undefined, 422);
    // Una mascota que ya no está no se ofrece.
    await ok(h.ana, "PUT", home.P(`/pets/${petId}/status`), { status: "REHOMED" });
    expect(JSON.stringify(await ok(h.ana, "GET", api("/costs/targets?query=nub")))).not.toContain(petId);
  });
});
