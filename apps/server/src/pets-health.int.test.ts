import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { refreshPet } from "@/modules/pets/server/reminders-sync";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";

// Pautas, vacunas, desparasitaciones, cartilla y próximos cuidados contra PostgreSQL REAL
// (docs/spec/04-mascotas.md, apartados 3.2, 3.3 y 3.11). Cada prueba trabaja en un hogar nuevo.

describe.skipIf(!integrationDatabaseAvailable())("mascotas: cartilla y pautas (PostgreSQL)", () => {
  let h: PetsHarness;
  beforeAll(async () => {
    h = await startPetsHarness("fogarr_pets_health");
  });
  afterAll(() => h?.stop());

  const today = todayIn("Europe/Madrid", new Date());
  const day = (days: number) => addToPlainDate(today, { days });
  const nextYear = (date: PlainDate) => addToPlainDate(date, { years: 1 });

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

  async function setup(extra: Record<string, unknown> = {}) {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    const plan = await ok(h.ana, "POST", home.P("/care-plans"), { petId, kind: "VACCINATION", name: "Pauta A", intervalValue: 1, intervalUnit: "YEAR", ...extra });
    return {
      home,
      petId,
      planId: plan.id as string,
      plan: () => ok(h.ana, "GET", home.P(`/care-plans/${plan.id}`)),
      vaccinate: (administeredOn: string, more: Record<string, unknown> = {}) => ok(h.ana, "POST", home.P("/vaccinations"), { petId, name: "Vacuna A", administeredOn, carePlanId: plan.id, ...more }),
      reminders: async () => (await h.reminders("carePlan", plan.id)).map((reminder) => [reminder.status, reminder.dueDate]),
    };
  }
  const refresh = (home: Home, petId: string) => {
    const source = h.source(home);
    return source.db.transaction((tx) => refreshPet({ ...source, db: tx }, petId));
  };

  it("RF-MAS-30: una pauta con última vez calcula la próxima y crea UN aviso con sus antelaciones; sin última vez, no avisa", async () => {
    const { planId, plan, reminders, home, petId } = await setup({ baselineDoneOn: day(-100), leadTimeDays: [3, 30, 3] });
    const due = nextYear(day(-100));
    expect(await plan()).toMatchObject({ lastDoneOn: day(-100), baselineDoneOn: day(-100), nextDueDate: due, isDueDateManual: false, isActive: true, leadTimeDays: [30, 3], status: "OK" });
    expect(await reminders()).toEqual([["PENDING", due]]);
    const [reminder] = await h.reminders("carePlan", planId);
    expect(reminder).toMatchObject({ kind: "pets.carePlan", dedupeKey: `pets:carePlan:${planId}`, leadTimes: [43_200, 4_320], titleParams: { pet: "Nube", plan: "Pauta A" } });

    const bare = await ok(h.ana, "POST", home.P("/care-plans"), { petId, kind: "OTHER", name: "Pauta B", intervalValue: 2, intervalUnit: "MONTH" });
    expect(bare).toMatchObject({ lastDoneOn: null, nextDueDate: null, status: null, leadTimeDays: [14, 3] });
    expect(await h.reminders("carePlan", bare.id)).toEqual([]);
    await fails(h.ana, "POST", home.P("/care-plans"), { petId, kind: "OTHER", name: "X", intervalValue: 0, intervalUnit: "DAY" }, 400);
    await fails(h.ana, "POST", home.P("/care-plans"), { petId, kind: "OTHER", name: "X", intervalValue: 1, intervalUnit: "DAY", baselineDoneOn: day(3) }, 422);
  });

  it("RF-MAS-31: registrar cierra el aviso pendiente y declara el siguiente; repasar después no cambia nada", async () => {
    const { home, petId, planId, plan, vaccinate, reminders } = await setup({ baselineDoneOn: addToPlainDate(today, { years: -1, days: 5 }) });
    expect(await reminders()).toEqual([["PENDING", day(5)]]);
    const saved = await vaccinate(today);
    expect(saved).toMatchObject({ carePlanId: planId, carePlanName: "Pauta A", administeredOn: today });
    expect(await plan()).toMatchObject({ lastDoneOn: today, nextDueDate: nextYear(today) });
    const after = await reminders();
    expect(after.sort()).toEqual([["DONE", day(5)], ["PENDING", nextYear(today)]].sort());
    const before = JSON.stringify(await h.reminders("carePlan", planId));
    await refresh(home, petId);
    await refresh(home, petId);
    expect(JSON.stringify(await h.reminders("carePlan", planId))).toBe(before);
    const [event] = await h.activity(home, "pets.vaccination.recorded");
    expect(event).toMatchObject({ refType: "vaccination", refId: saved.id, summaryParams: { pet: "Nube" } });
    expect(JSON.stringify(event)).not.toContain("Vacuna A");
  });

  it("RF-MAS-31: «validez hasta» manda sobre la periodicidad", async () => {
    const { plan, vaccinate } = await setup();
    await vaccinate(today, { validUntilDate: addToPlainDate(today, { years: 3 }) });
    expect((await plan()).nextDueDate).toBe(addToPlainDate(today, { years: 3 }));
  });

  it("RF-MAS-31: apuntar tarde uno antiguo no retrasa la pauta ni quita la fecha puesta a mano", async () => {
    const { home, planId, plan, vaccinate, reminders } = await setup();
    await vaccinate(day(-30));
    await ok(h.ana, "PATCH", home.P(`/care-plans/${planId}`), { nextDueDate: day(50) });
    await vaccinate(day(-400));
    expect(await plan()).toMatchObject({ lastDoneOn: day(-30), nextDueDate: day(50), isDueDateManual: true });
    expect((await reminders()).filter(([status]) => status === "PENDING")).toEqual([["PENDING", day(50)]]);
    // Uno nuevo sí la cumple.
    await vaccinate(today);
    expect(await plan()).toMatchObject({ lastDoneOn: today, nextDueDate: nextYear(today), isDueDateManual: false });
  });

  it("RF-MAS-31: corregir, mover a otra pauta o borrar un registro recalcula las dos pautas y sus avisos", async () => {
    const { home, petId, plan, vaccinate, reminders } = await setup();
    await vaccinate(day(-200));
    const last = await vaccinate(day(-10));
    await ok(h.ana, "PATCH", home.P(`/vaccinations/${last.id}`), { administeredOn: day(-5) });
    expect((await plan()).nextDueDate).toBe(nextYear(day(-5)));

    const other = await ok(h.ana, "POST", home.P("/care-plans"), { petId, kind: "OTHER", name: "Pauta B", intervalValue: 1, intervalUnit: "MONTH" });
    await ok(h.ana, "PATCH", home.P(`/vaccinations/${last.id}`), { carePlanId: other.id });
    expect(await plan()).toMatchObject({ lastDoneOn: day(-200), nextDueDate: nextYear(day(-200)) });
    expect(await ok(h.ana, "GET", home.P(`/care-plans/${other.id}`))).toMatchObject({ lastDoneOn: day(-5) });
    expect((await reminders()).filter(([status]) => status === "PENDING")).toEqual([["PENDING", nextYear(day(-200))]]);

    await ok(h.ana, "DELETE", home.P(`/vaccinations/${last.id}`));
    expect(await ok(h.ana, "GET", home.P(`/care-plans/${other.id}`))).toMatchObject({ lastDoneOn: null, nextDueDate: null });
    expect((await h.reminders("carePlan", other.id)).filter((reminder) => reminder.status === "PENDING")).toEqual([]);
  });

  it("RF-MAS-31: borrar el único registro devuelve la pauta a la fecha que tenía, y vuelve a avisar", async () => {
    const { home, plan, vaccinate, reminders } = await setup({ nextDueDate: day(8) });
    const saved = await vaccinate(today);
    expect((await plan()).nextDueDate).toBe(nextYear(today));
    await ok(h.ana, "DELETE", home.P(`/vaccinations/${saved.id}`));
    expect(await plan()).toMatchObject({ lastDoneOn: null, nextDueDate: day(8), isDueDateManual: true });
    expect((await reminders()).filter(([status]) => status === "PENDING")).toEqual([["PENDING", day(8)]]);

    // Lo mismo con una última vez a mano: la fecha es la que ya se había cumplido.
    const second = await setup({ baselineDoneOn: addToPlainDate(today, { years: -1, days: 5 }) });
    const mistake = await second.vaccinate(today);
    await ok(h.ana, "DELETE", second.home.P(`/vaccinations/${mistake.id}`));
    expect((await second.plan()).nextDueDate).toBe(day(5));
    expect((await second.reminders()).filter(([status]) => status === "PENDING")).toEqual([["PENDING", day(5)]]);
  });

  it("RF-NUC-175 y RF-MAS-31: completar el aviso de una pauta desde el núcleo no lo cierra: pide el registro, y guardarlo lo cierra", async () => {
    const { home, petId, planId, vaccinate } = await setup({ nextDueDate: today });
    const api = `/api/v1/households/${home.id}/reminders`;
    const [open] = await h.reminders("carePlan", planId);
    const url = `${api}/${open?.id}`;
    const path = `/h/${home.id}/pets/care-plans/${planId}/record`;
    expect((await ok(h.ana, "GET", url)).completionForm).toEqual({ path });
    // Quien no puede registrar lo ve, pero sin formulario.
    expect((await ok(h.eva, "GET", url)).completionForm).toEqual({ path: null });
    const refused = await h.ana.send("POST", `${url}/complete`, {});
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "REMINDER_NEEDS_RECORD", data: { path } });
    expect(refused.json.message).toContain("Sigue pendiente");
    expect(await ok(h.ana, "GET", url)).toMatchObject({ status: "PENDING", completedAt: null });
    expect((await h.outbox(home)).filter((row) => row.event === "core.reminder.completed")).toEqual([]);

    await vaccinate(today);
    expect(await ok(h.ana, "GET", url)).toMatchObject({ status: "DONE", completionForm: { path: null } });
    // Ya hecho, completarlo devuelve lo mismo.
    expect((await ok(h.ana, "POST", `${url}/complete`, {})).reminder.status).toBe("DONE");

    // Tampoco se omite (RF-NUC-175 e), y las demás pautas también piden su registro.
    for (const kind of ["DEWORMING_INTERNAL", "CHECKUP"]) {
      const plan = await ok(h.ana, "POST", home.P("/care-plans"), { petId, kind, name: "Pauta D", intervalValue: 1, intervalUnit: "MONTH", nextDueDate: today });
      const [reminder] = await h.reminders("carePlan", plan.id);
      await fails(h.ana, "POST", `${api}/${reminder?.id}/complete`, {}, 409, "REMINDER_NEEDS_RECORD");
      const skipped = await h.ana.send("POST", `${api}/${reminder?.id}/skip`, {});
      expect(skipped.status).toBe(409);
      expect(skipped.json).toMatchObject({ code: "REMINDER_NOT_SKIPPABLE", data: { path: expect.stringContaining(plan.id) } });
      expect(await ok(h.ana, "GET", `${api}/${reminder?.id}`)).toMatchObject({ status: "PENDING", canSkip: false });
      expect((await ok(h.ana, "POST", `${api}/${reminder?.id}/snooze`, { until: day(2) })).status).toBe("PENDING");
    }
  });

  it("RF-MAS-31: un registro solo cumple una pauta de su tipo y de su mascota", async () => {
    const { home, petId, planId } = await setup();
    const kinds: Record<string, string> = {};
    for (const kind of ["DEWORMING_INTERNAL", "DEWORMING_EXTERNAL", "CHECKUP", "OTHER"]) kinds[kind] = (await ok(h.ana, "POST", home.P("/care-plans"), { petId, kind, name: kind, intervalValue: 1, intervalUnit: "MONTH" })).id;
    await fails(h.ana, "POST", home.P("/vaccinations"), { petId, name: "Vacuna A", carePlanId: kinds["CHECKUP"] }, 422);
    await fails(h.ana, "POST", home.P("/dewormings"), { petId, type: "INTERNAL", carePlanId: kinds["DEWORMING_EXTERNAL"] }, 422);
    await fails(h.ana, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: today, carePlanId: planId }, 422);
    await ok(h.ana, "POST", home.P("/dewormings"), { petId, type: "BOTH", carePlanId: kinds["DEWORMING_EXTERNAL"] });
    await ok(h.ana, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: today, carePlanId: kinds["CHECKUP"] });
    const external = await ok(h.ana, "POST", home.P("/dewormings"), { petId, type: "EXTERNAL", carePlanId: kinds["DEWORMING_EXTERNAL"] });
    await fails(h.ana, "PATCH", home.P(`/dewormings/${external.id}`), { type: "INTERNAL" }, 422);
    await fails(h.ana, "PATCH", home.P(`/care-plans/${kinds["CHECKUP"]}`), { kind: "VACCINATION" }, 422);
    await ok(h.ana, "PATCH", home.P(`/care-plans/${kinds["CHECKUP"]}`), { kind: "OTHER" });
    const other = await h.newPet(home, { name: "Otra" });
    await fails(h.ana, "POST", home.P("/vaccinations"), { petId: other, name: "Vacuna A", carePlanId: planId }, 404);
  });

  it("RF-MAS-30: desactivar retira el aviso y reactivar lo devuelve; borrar conserva los registros", async () => {
    const { home, planId, vaccinate, reminders } = await setup();
    const vaccination = await vaccinate(day(-1));
    await ok(h.ana, "PATCH", home.P(`/care-plans/${planId}`), { isActive: false });
    expect(await reminders()).toEqual([["CANCELLED", nextYear(day(-1))]]);
    expect(await ok(h.ana, "PATCH", home.P(`/care-plans/${planId}`), { isActive: true })).toMatchObject({ status: "OK" });
    expect((await reminders()).filter(([status]) => status === "PENDING")).toHaveLength(1);
    await ok(h.ana, "DELETE", home.P(`/care-plans/${planId}`));
    expect((await reminders()).filter(([status]) => status === "PENDING")).toEqual([]);
    expect(await ok(h.ana, "GET", home.P(`/vaccinations/${vaccination.id}`))).toMatchObject({ carePlanId: null, carePlanName: null });
  });

  it("RF-MAS-30: la próxima fecha a mano mueve el aviso, `null` la devuelve a la calculada y reenviar la misma no la hace manual", async () => {
    const { home, planId, reminders } = await setup({ baselineDoneOn: day(-10) });
    const patch = (body: object) => ok(h.ana, "PATCH", home.P(`/care-plans/${planId}`), body);
    const due = nextYear(day(-10));
    expect(await patch({ nextDueDate: due })).toMatchObject({ isDueDateManual: false });
    expect(await patch({ nextDueDate: day(3), name: "Pauta C" })).toMatchObject({ nextDueDate: day(3), isDueDateManual: true, status: "DUE_SOON" });
    expect(await reminders()).toEqual([["PENDING", day(3)]]);
    expect(await patch({ nextDueDate: null })).toMatchObject({ nextDueDate: due, isDueDateManual: false });
    expect(await reminders()).toEqual([["PENDING", due]]);
  });

  it("RF-MAS-20 a y b, RF-MAS-21: se guarda todo, se corrige y se vacía; una fecha futura o una validez anterior, 422", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    const [photo, second] = [await h.ana.upload(home), await h.ana.upload(home)];
    const full = { name: "Vacuna A", administeredOn: day(-3), targets: ["A", "B", "A"], productName: "Producto A", manufacturer: "Marca A", batchNumber: "L1", validUntilDate: day(100), administeredBy: "Persona A", notes: "Nota", photoAttachmentIds: [photo] };
    const saved = await ok(h.ana, "POST", home.P("/vaccinations"), { petId, ...full });
    expect(saved).toMatchObject({ ...full, targets: ["A", "B"], carePlanId: null, canUpdate: true, canDelete: true });
    expect(await ok(h.ana, "PATCH", home.P(`/vaccinations/${saved.id}`), { productName: null, targets: [], photoAttachmentIds: [second] })).toMatchObject({ productName: null, targets: [], photoAttachmentIds: [second], batchNumber: "L1" });
    await fails(h.ana, "POST", home.P("/vaccinations"), { petId, name: "Vacuna A", administeredOn: day(2) }, 422);
    await fails(h.ana, "PATCH", home.P(`/vaccinations/${saved.id}`), { validUntilDate: day(-50) }, 422);
    await ok(h.ana, "DELETE", home.P(`/vaccinations/${saved.id}`));
    expect(await integrationDb().selectFrom("core_attachment_link").select("attachmentId").where("refId", "=", saved.id).execute()).toEqual([]);

    const deworming = await ok(h.ana, "POST", home.P("/dewormings"), { petId, type: "BOTH", productName: "Producto B", form: "Pipeta", weightGrams: 12_000, protectedUntilDate: day(30) });
    expect(deworming).toMatchObject({ administeredOn: today, type: "BOTH", form: "Pipeta", weightGrams: 12_000, protectedUntilDate: day(30) });
    expect(await ok(h.ana, "PATCH", home.P(`/dewormings/${deworming.id}`), { type: "EXTERNAL", weightGrams: null })).toMatchObject({ type: "EXTERNAL", weightGrams: null, form: "Pipeta" });
    await fails(h.ana, "PATCH", home.P(`/dewormings/${deworming.id}`), { protectedUntilDate: day(-1) }, 422);
    expect((await h.activity(home, "pets.deworming.recorded"))[0]).toMatchObject({ refId: deworming.id, summaryParams: { pet: "Nube" } });
  });

  it("RF-MAS-22: la cartilla junta los cuatro tipos de lo último a lo más antiguo, se filtra y se pagina sin repetir", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    const photo = await h.ana.upload(home);
    await ok(h.ana, "POST", home.P("/vaccinations"), { petId, name: "Vacuna A", productName: "Producto A", administeredOn: day(-4), photoAttachmentIds: [photo] });
    await ok(h.ana, "POST", home.P("/dewormings"), { petId, type: "BOTH", administeredOn: day(-3) });
    await ok(h.ana, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: day(-2), reason: "DENTAL", vetName: "Persona A" });
    await ok(h.ana, "POST", home.P("/visits"), { petId, status: "SCHEDULED", visitDate: day(6) });
    await ok(h.ana, "POST", home.P("/medications"), { petId, name: "Pastilla A", dose: "Una", schedule: "AS_NEEDED", startDate: day(-1) });
    const page = (query = "") => ok(h.eva, "GET", home.P(`/pets/${petId}/timeline${query}`));
    const all = await page();
    expect(all.items.map((item: Record<string, unknown>) => [item["kind"], item["date"], item["title"], item["subtitle"], item["status"], item["attachmentCount"]])).toEqual([
      ["VISIT", day(6), "Revisión", null, "SCHEDULED", 0],
      ["MEDICATION", day(-1), "Pastilla A", "Una", "ACTIVE", 0],
      ["VISIT", day(-2), "Dental", "Persona A", "COMPLETED", 0],
      ["DEWORMING", day(-3), "Desparasitación interna y externa", null, null, 0],
      ["VACCINATION", day(-4), "Vacuna A", "Producto A", null, 1],
    ]);
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const next: { items: Array<{ id: string }>; nextCursor: string | null } = await page(`?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      ids.push(...next.items.map((item) => item.id));
      cursor = next.nextCursor;
    } while (cursor);
    expect(ids).toEqual(all.items.map((item: { id: string }) => item.id));
    expect((await page("?kinds=VACCINATION,DEWORMING")).items).toHaveLength(2);
    await fails(h.ana, "GET", home.P(`/pets/${petId}/timeline?kinds=OTRA`), undefined, 422);
    await fails(h.ana, "GET", home.P(`/pets/${petId}/timeline?cursor=roto`), undefined, 422);
  });

  it("RF-MAS-32 e: sin un conjunto de plantillas revisado no se sugiere ninguna", async () => {
    const home = await h.newHome();
    const petId = await h.newPet(home);
    expect(await ok(h.ana, "GET", home.P("/care-plan-templates?speciesKey=dog"))).toEqual({ items: [] });
    await fails(h.ana, "POST", home.P("/care-plans"), { petId, kind: "OTHER", name: "X", intervalValue: 1, intervalUnit: "DAY", templateKey: "inventada" }, 422);
  });

  it("RF-MAS-120 y RF-MAS-33: vencidos primero y, entre ellos, los obligatorios; una sola lista para la ficha, la lista y el widget", async () => {
    const home = await h.newHome();
    const [one, two] = [await h.newPet(home, { name: "Una" }), await h.newPet(home, { name: "Dos" })];
    const plan = (petId: string, name: string, nextDueDate: string, isRequired = false) => ok(h.ana, "POST", home.P("/care-plans"), { petId, kind: "OTHER", name, intervalValue: 1, intervalUnit: "YEAR", nextDueDate, isRequired });
    await plan(one, "Vencida", day(-9));
    await plan(two, "Obligatoria vencida", day(-2), true);
    await plan(one, "Lejana", day(200));
    await plan(two, "Obligatoria", day(20), true);
    await ok(h.ana, "POST", home.P("/visits"), { petId: one, status: "SCHEDULED", visitDate: day(4), startTime: "09:30" });
    const seen = await ok(h.ana, "POST", home.P("/visits"), { petId: one, status: "COMPLETED", visitDate: day(-1), followUpDate: day(12) });
    await ok(h.ana, "POST", `/api/v1/households/${home.id}/documents`, { title: "Papel A", kind: "pets.passport", subject: { moduleId: "pets", entityType: "pet", entityId: two }, expiresOn: day(15) });

    const list = async (query = "", user = h.eva) => (await ok(user, "GET", home.P(`/upcoming${query}`))).items;
    const rows = (items: Array<Record<string, unknown>>) => items.map((item) => [item["kind"], item["petName"], item["title"], item["dueDate"], item["status"]]);
    expect(rows(await list("", h.ana))).toEqual([
      ["CARE_PLAN", "Dos", "Obligatoria vencida", day(-2), "OVERDUE"],
      ["CARE_PLAN", "Una", "Vencida", day(-9), "OVERDUE"],
      ["VISIT", "Una", "Visita al veterinario", day(4), "DUE_SOON"],
      ["FOLLOW_UP", "Una", "Volver al veterinario", day(12), "DUE_SOON"],
      ["DOCUMENT", "Dos", "Papel A", day(15), "DUE_SOON"],
      ["CARE_PLAN", "Dos", "Obligatoria", day(20), "DUE_SOON"],
    ]);
    expect(await list("?days=7", h.ana)).toHaveLength(3);
    expect(await list("?days=366", h.ana)).toHaveLength(7);
    expect((await list(`?petId=${one}`, h.ana)).every((item: { petId: string }) => item.petId === one)).toBe(true);

    const [dos, una] = (await ok(h.ana, "GET", home.P("/pets"))).items;
    expect(dos).toMatchObject({ name: "Dos", overdueCount: 1, nextCare: { title: "Obligatoria vencida", isRequired: true } });
    expect(una).toMatchObject({ name: "Una", overdueCount: 1, nextCare: { title: "Vencida" } });
    expect((await ok(h.ana, "GET", home.P(`/pets/${one}`))).upcoming).toHaveLength(3);

    // Atender la revisión desde los recordatorios la quita de aquí.
    const [followUp] = await h.reminders("vetVisit", seen.id);
    await ok(h.ana, "POST", `/api/v1/households/${home.id}/reminders/${followUp?.id}/complete`, {});
    expect(rows(await list("", h.ana)).some(([kind]) => kind === "FOLLOW_UP")).toBe(false);
  });

  it("RNF-MAS-06 (sin N+1): la lista hace las mismas consultas con una mascota que con diez", async () => {
    const home = await h.newHome();
    const { listPets } = await import("@/modules/pets/server/pets.service");
    const count = async () => {
      const ctx = await h.contextOf(h.ana, home);
      let queries = 0;
      const db = { ...ctx.db, selectFrom: ((...args: Parameters<typeof ctx.db.selectFrom>) => ((queries += 1), ctx.db.selectFrom(...args))) as typeof ctx.db.selectFrom };
      await listPets({ ...ctx, db }, { householdId: home.id }, h.t);
      return queries;
    };
    await h.newPet(home);
    const single = await count();
    for (let index = 0; index < 9; index += 1) await h.newPet(home, { name: `M${index}` });
    expect(await count()).toBe(single);
  });
});
