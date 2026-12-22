import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { upload } from "@/core/attachments";
import { scanReminders } from "@/core/reminders";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { onMemberLeft } from "@/modules/vehicles/server/member-events";
import { refreshHousehold } from "@/modules/vehicles/server/refresh";
import { syncReminders } from "@/modules/vehicles/server/sync.job";
import { startVehiclesHarness, type Home, type Reply, type User, type VehiclesHarness } from "./vehicles.harness";

// Planes de mantenimiento e intervenciones de Vehículos, de extremo a extremo y contra PostgreSQL REAL
// (docs/spec/05-vehiculos.md, apartados 3.4, 3.7, 8.1, 8.2 y 9.2).

const TZ = "Europe/Madrid";
const today = todayIn(TZ, new Date());
const day = (days: number): PlainDate => addToPlainDate(today, { days });
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");

describe.skipIf(!integrationDatabaseAvailable())("vehículos: planes e intervenciones (PostgreSQL)", () => {
  let h: VehiclesHarness;
  let home: Home;
  let car: string;

  beforeAll(async () => {
    h = await startVehiclesHarness("fogarr_veh_service");
  });
  afterAll(async () => h?.stop());
  beforeEach(async () => {
    home = await h.newHome();
    car = await h.newVehicle(home);
  });

  const ok = (reply: Reply, status = 200) => {
    expect(reply.status, reply.text).toBe(status);
    return reply.json;
  };
  const url = (rest: string, vehicle = car) => home.V(`/vehicles/${vehicle}${rest}`);
  const read = async (km: number, date: PlainDate = today, vehicle = car) => ok(await h.ana.send("POST", url("/odometer-readings", vehicle), { odometerKm: km, readingDate: date }), 201);
  const plan = async (body: Record<string, unknown> = {}, user: User = h.ana, vehicle = car) => ok(await user.send("POST", url("/service-plans", vehicle), { title: "Cambio de aceite", ...body }), 201);
  const patchPlan = async (id: string, body: Record<string, unknown>) => ok(await h.ana.send("PATCH", url(`/service-plans/${id}`), body));
  const planNow = async (id: string) => ok(await h.ana.send("GET", url("/service-plans"))).items.find((item: { id: string }) => item.id === id);
  const planRow = (id: string) => integrationDb().selectFrom("vehicles_service_plan").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const record = async (body: Record<string, unknown> = {}, user: User = h.ana) => ok(await user.send("POST", url("/service-records"), { title: "Revisión", ...body }), 201);
  const reminders = (id: string) => h.reminders("servicePlan", id);
  const pending = async (id: string) => (await reminders(id)).filter((row) => row.status === "PENDING");
  const mark = async (user: User, id: string, action: "complete" | "skip", body: Record<string, unknown> = {}) =>
    ok(await user.send("POST", `/api/v1/households/${home.id}/reminders/${(await pending(id))[0]?.id}/${action}`, body));
  const readings = () => integrationDb().selectFrom("vehicles_odometer_reading").selectAll().where("vehicleId", "=", car).orderBy("readingDate").execute();
  const attach = async (name = "factura.pdf") => (await upload(await h.contextOf(h.ana, home), new File([new Uint8Array(PDF)], name, { type: "application/pdf" }))).id;
  const sync = (now = new Date()) => syncReminders({}, { id: "prueba", now, signal: new AbortController().signal } as Parameters<typeof syncReminders>[1]);

  // ------------------------------------------------------------------ Planes

  it("RF-VEH-13: sin intervalo no hay plan; por kilómetros hace falta saber cuántos lleva", async () => {
    expect((await h.ana.send("POST", url("/service-plans"), { title: "Nada" })).status).toBe(422);
    expect((await h.ana.send("POST", url("/service-plans"), { title: "Aceite", intervalKm: 15_000 })).json.code).toBe("PLAN_REQUIRES_ODOMETER");
    const bike = await h.newVehicle(home, { type: "BICYCLE", name: "Bici", tracksOdometer: false });
    expect((await h.ana.send("POST", url("/service-plans", bike), { title: "Cadena", intervalKm: 500, baselineOdometerKm: 0 })).json.code).toBe("PLAN_REQUIRES_ODOMETER");
    // Los dos a `null` al editar, tampoco.
    const { id } = await plan({ intervalMonths: 12 });
    expect((await h.ana.send("PATCH", url(`/service-plans/${id}`), { intervalMonths: null })).status).toBe(422);
    expect((await h.ana.send("POST", url("/service-plans"), { title: "Aceite", intervalMonths: 1, baselineDate: day(5) })).status).toBe(422);
  });

  it("RF-VEH-13 c: sin decir cuándo fue la última vez, hoy y los kilómetros actuales, como estimación", async () => {
    await read(40_000, day(-60));
    await read(42_000);
    expect(await plan({ intervalKm: 15_000, intervalMonths: 12 })).toMatchObject({ lastDoneDate: today, lastDoneOdometerKm: 42_000, isBaselineEstimated: true, nextDueOdometerKm: 57_000, nextDueDate: addToPlainDate(today, { months: 12 }) });
    // Con la fecha, los kilómetros de aquel día; siguen siendo una suposición hasta que se digan.
    const dated = await plan({ intervalKm: 15_000, baselineDate: day(-30) });
    expect(dated).toMatchObject({ lastDoneDate: day(-30), lastDoneOdometerKm: 40_000, isBaselineEstimated: true });
    expect(await patchPlan(dated.id, { baselineDate: day(-30), baselineOdometerKm: 41_000 })).toMatchObject({ lastDoneOdometerKm: 41_000, isBaselineEstimated: false });
  });

  it("RF-VEH-14: vence por kilómetros o por tiempo, lo que ocurra antes, y el estado cambia al apuntar una lectura", async () => {
    await read(60_000, day(-100));
    const both = await plan({ intervalKm: 15_000, intervalMonths: 12, baselineDate: day(-100), baselineOdometerKm: 60_000 });
    expect(both).toMatchObject({ status: "OK", nextDueOdometerKm: 75_000, nextDueDate: addToPlainDate(day(-100), { months: 12 }), remainingKm: 15_000 });
    await read(74_200, day(-1));
    expect(await planNow(both.id)).toMatchObject({ status: "DUE_SOON", remainingKm: 800 });
    await read(75_001);
    expect(await planNow(both.id)).toMatchObject({ status: "OVERDUE", remainingKm: -1 });
    const late = await plan({ title: "Frenos", intervalKm: 90_000, intervalMonths: 12, baselineDate: addToPlainDate(day(-1), { months: -12 }), baselineOdometerKm: 60_000 });
    expect(late.status).toBe("OVERDUE");
    // El más urgente, primero; uno desactivado, el último y sin vencer.
    await patchPlan(both.id, { isActive: false });
    expect(ok(await h.eva.send("GET", url("/service-plans"))).items.map((item: { id: string; status: string }) => [item.id, item.status])).toEqual([[late.id, "OVERDUE"], [both.id, "OK"]]);
  });

  it("RF-VEH-36: un recordatorio por plan y ciclo, con la fecha más temprana y los kilómetros en el título", async () => {
    await read(50_000, day(-100));
    await read(60_000);
    // 100 km al día: 5.000 km son 50 días; por tiempo serían 12 meses.
    const { id } = await plan({ intervalKm: 5_000, intervalMonths: 12 });
    expect(await reminders(id)).toMatchObject([{ status: "PENDING", kind: "vehicles.service", dedupeKey: `vehicles:service:${id}:0`, dueDate: day(50), titleKey: "vehicles.reminder.serviceKm", titleParams: { plan: "Cambio de aceite", vehicle: "León", km: 65_000 } }]);
    const byTime = await plan({ title: "Frenos", intervalMonths: 1, baselineDate: today });
    expect(await reminders(byTime.id)).toMatchObject([{ dueDate: addToPlainDate(today, { months: 1 }), titleKey: "vehicles.reminder.service" }]);
  });

  it("RF-VEH-36 a: una estimación que se mueve menos de 7 días no mueve el aviso; al vencer por kilómetros, sí", async () => {
    await read(50_000, day(-100));
    await read(59_000, day(-10));
    const { id } = await plan({ intervalKm: 5_000, baselineDate: day(-10), baselineOdometerKm: 59_000 });
    const [before] = await reminders(id);
    expect(before?.dueDate).toBe(day(40));
    await read(60_100);
    expect(await reminders(id)).toMatchObject([{ id: before?.id, dueDate: day(40) }]);
    ok(await h.ana.send("DELETE", url(`/odometer-readings/${(await readings()).at(-1)?.id}`)));
    await read(64_500);
    const [after, ...others] = await reminders(id);
    expect(others).toHaveLength(0);
    expect(after?.id).toBe(before?.id);
    expect([today, day(1)]).toContain(after?.dueDate);
    expect((await planNow(id)).status).toBe("OVERDUE");
  });

  it("RF-VEH-36 c: sin estimación ni intervalo por tiempo no hay recordatorio y el plan lo dice", async () => {
    await read(10_000);
    const { id, needsReadings, effectiveDueDate } = await plan({ intervalKm: 15_000 });
    expect({ needsReadings, effectiveDueDate }).toEqual({ needsReadings: true, effectiveDueDate: null });
    expect(await reminders(id)).toHaveLength(0);
    ok(await h.ana.send("PATCH", home.V(`/vehicles/${car}`), { estimatedAnnualKm: 15_000 }));
    expect(await planNow(id)).toMatchObject({ needsReadings: false, effectiveDueDate: day(365) });
    expect(await pending(id)).toHaveLength(1);
  });

  it("RF-VEH-13 (ciclos): cambiar el intervalo o reactivar vuelve a avisar de uno ya omitido; cambiar el título, no", async () => {
    const { id } = await plan({ intervalMonths: 1 });
    await mark(h.ana, id, "skip");
    await h.deliver(home);
    await patchPlan(id, { title: "Aceite y filtro", notes: "5W30" });
    expect(await pending(id)).toHaveLength(0);
    expect((await planRow(id)).cycleNumber).toBe(0);
    await sync();
    expect(await pending(id)).toHaveLength(0);

    await patchPlan(id, { intervalMonths: 2 });
    expect(await pending(id)).toMatchObject([{ dedupeKey: `vehicles:service:${id}:1`, dueDate: addToPlainDate(today, { months: 2 }) }]);
    await patchPlan(id, { isActive: false });
    expect(await pending(id)).toHaveLength(0);
    await patchPlan(id, { isActive: true });
    expect(await pending(id)).toHaveLength(1);
    // Guardar lo mismo no empieza nada.
    const cycle = (await planRow(id)).cycleNumber;
    await patchPlan(id, { intervalMonths: 2, isActive: true });
    expect((await planRow(id)).cycleNumber).toBe(cycle);
  });

  it("RF-VEH-13 (borrar): conserva las intervenciones y cancela el aviso", async () => {
    const { id } = await plan({ intervalMonths: 1, baselineDate: day(-90) });
    const done = await record({ servicePlanIds: [id] });
    ok(await h.ana.send("DELETE", url(`/service-plans/${id}`)));
    expect((await reminders(id)).map((row) => row.status).sort()).toEqual(["CANCELLED", "DONE"]);
    expect(ok(await h.ana.send("GET", url(`/service-records/${done.id}`))).plans).toEqual([]);
    expect(await h.activity(home, "vehicles.servicePlan.deleted")).toHaveLength(1);
  });

  // ------------------------------------------------------------------ Intervenciones

  it("RF-VEH-16: guarda taller, garantía y adjuntos por su papel; con kilómetros crea la lectura", async () => {
    const workshop = await h.newContact(home, "Talleres Pepe");
    const [invoice, photo] = [await attach(), await attach("foto.pdf")];
    const saved = await record({ kind: "REPAIR", odometerKm: 30_000, serviceDate: day(-3), workshopContactId: workshop, description: "Embrague", warrantyUntilDate: day(300), warrantyUntilKm: 50_000, invoiceAttachmentIds: [invoice], photoAttachmentIds: [photo] });
    expect(saved).toMatchObject({ kind: "REPAIR", odometerKm: 30_000, workshopContact: { name: "Talleres Pepe" }, warrantyUntilDate: day(300), warrantyUntilKm: 50_000, invoiceAttachmentIds: [invoice], photoAttachmentIds: [photo], needsReview: false, cost: null, warnings: [] });
    expect(await readings()).toMatchObject([{ odometerKm: 30_000, readingDate: day(-3), source: "SERVICE", sourceId: saved.id }]);

    ok(await h.ana.send("PATCH", url(`/service-records/${saved.id}`), { odometerKm: 30_500, serviceDate: day(-2), photoAttachmentIds: [] }));
    expect(await readings()).toMatchObject([{ odometerKm: 30_500, readingDate: day(-2) }]);
    expect(ok(await h.ana.send("GET", url(`/service-records/${saved.id}`)))).toMatchObject({ invoiceAttachmentIds: [invoice], photoAttachmentIds: [] });
    ok(await h.ana.send("DELETE", url(`/service-records/${saved.id}`)));
    expect(await readings()).toHaveLength(0);
    expect(await integrationDb().selectFrom("core_attachment_link").select("id").where("refId", "=", saved.id).execute()).toHaveLength(0);
  });

  it("RF-VEH-16 (validación): taller y «lo hice yo» a la vez, garantía anterior, fecha futura y sección desactivada", async () => {
    const workshop = await h.newContact(home, "Taller");
    const post = async (body: Record<string, unknown>, vehicle = car) => h.ana.send("POST", url("/service-records", vehicle), { title: "X", ...body });
    expect((await post({ workshopContactId: workshop, isSelfService: true })).status).toBe(422);
    expect((await post({ warrantyUntilDate: day(-1) })).status).toBe(422);
    expect((await post({ serviceDate: day(3) })).status).toBe(422);
    const bike = await h.newVehicle(home, { type: "BICYCLE", name: "Bici", tracksOdometer: false });
    expect((await post({ odometerKm: 10 }, bike)).json.code).toBe("SECTION_DISABLED");
    const own = await record({ isSelfService: true });
    expect((await h.ana.send("PATCH", url(`/service-records/${own.id}`), { workshopContactId: workshop })).status).toBe(422);
    expect(ok(await h.ana.send("PATCH", url(`/service-records/${own.id}`), { workshopContactId: workshop, isSelfService: false }))).toMatchObject({ isSelfService: false, workshopContactId: workshop });
    await read(20_000, day(-1));
    expect((await post({ odometerKm: 10 })).json).toMatchObject({ code: "ODOMETER_INCONSISTENT", data: { odometerKm: 20_000, relation: "EARLIER" } });
  });

  it("RF-VEH-16 c y RF-VEH-39: el importe crea un gasto, que sigue al registro; la factura pasa y las fotos no", async () => {
    const [invoice, photo] = [await attach(), await attach("foto.pdf")];
    const saved = await record({ title: "Aceite", amountCents: 12_050, serviceDate: day(-4), invoiceAttachmentIds: [invoice], photoAttachmentIds: [photo], cost: { paidByMemberId: home.berta } });
    expect(saved.cost).toMatchObject({ amountCents: 12_050, date: day(-4), description: "Aceite · León", status: "LINKED", paidByMemberId: home.berta });
    const cost = await h.costOf("serviceRecord", saved.id);
    const links = await integrationDb().selectFrom("core_attachment_link").select("attachmentId").where("refModule", "=", "expenses").where("refId", "=", cost?.providerRefId ?? "").execute();
    expect(links.map((link) => link.attachmentId)).toEqual([invoice]);

    const edited = ok(await h.ana.send("PATCH", url(`/service-records/${saved.id}`), { title: "Aceite y filtro", amountCents: 13_000, serviceDate: day(-3) }));
    expect(edited.cost).toMatchObject({ amountCents: 13_000, date: day(-3), description: "Aceite y filtro · León" });
    expect(await integrationDb().selectFrom("expenses_expense").select(["amountCents", "date"]).where("id", "=", cost?.providerRefId ?? "").executeTakeFirst()).toEqual({ amountCents: 13_000, date: day(-3) });
    ok(await h.ana.send("DELETE", url(`/service-records/${saved.id}`), { deleteExpense: false }));
    expect(await h.costOf("serviceRecord", saved.id)).toBeUndefined();
    expect(await integrationDb().selectFrom("expenses_expense").select("originId").where("id", "=", cost?.providerRefId ?? "").executeTakeFirst()).toEqual({ originId: null });
    // Sin gasto, si se pide.
    expect((await record({ amountCents: 500, cost: { createExpense: false } })).cost.status).toBe("UNLINKED");
  });

  it("RF-VEH-17 a y b: cumple dos planes, completa sus avisos y borrarla los devuelve a la vez anterior", async () => {
    await read(60_000, day(-200));
    const oil = await plan({ intervalKm: 15_000, intervalMonths: 6, baselineDate: day(-200), baselineOdometerKm: 60_000 });
    const filter = await plan({ title: "Filtro", intervalMonths: 6, baselineDate: day(-200) });
    expect([oil.status, filter.status]).toEqual(["OVERDUE", "OVERDUE"]);
    const saved = await record({ odometerKm: 74_000, servicePlanIds: [oil.id, filter.id] });
    expect(saved.plans.map((item: { title: string }) => item.title)).toEqual(["Cambio de aceite", "Filtro"]);
    expect(await planNow(oil.id)).toMatchObject({ status: "OK", lastDoneDate: today, lastDoneOdometerKm: 74_000, lastServiceRecordId: saved.id, nextDueOdometerKm: 89_000 });
    for (const id of [oil.id, filter.id]) expect((await reminders(id)).map((row) => [row.status, row.completedOn])).toEqual([["DONE", today], ["PENDING", null]]);
    // El eco del núcleo no crea nada.
    await h.deliver(home);
    expect(ok(await h.ana.send("GET", url("/service-records"))).items).toHaveLength(1);

    ok(await h.ana.send("DELETE", url(`/service-records/${saved.id}`)));
    expect(await planNow(oil.id)).toMatchObject({ status: "OVERDUE", lastDoneDate: day(-200), lastDoneOdometerKm: 60_000, lastServiceRecordId: null });
    expect(await pending(oil.id)).toHaveLength(1);
  });

  it("RF-VEH-17 b: apuntar tarde una antigua no mueve el plan; corregir la fecha o los planes, sí", async () => {
    const { id } = await plan({ intervalMonths: 12, baselineDate: day(-900) });
    const recent = await record({ serviceDate: day(-10), servicePlanIds: [id] });
    const cycle = (await planRow(id)).cycleNumber;
    const old = await record({ serviceDate: day(-400), servicePlanIds: [id] });
    expect(await planRow(id)).toMatchObject({ lastDoneDate: day(-10), cycleNumber: cycle });
    ok(await h.ana.send("PATCH", url(`/service-records/${recent.id}`), { serviceDate: day(-20) }));
    expect((await planNow(id)).lastDoneDate).toBe(day(-20));
    ok(await h.ana.send("PATCH", url(`/service-records/${recent.id}`), { servicePlanIds: [] }));
    expect(await planNow(id)).toMatchObject({ lastDoneDate: day(-400), lastServiceRecordId: old.id });
    expect(ok(await h.ana.send("GET", url(`/service-records?servicePlanId=${id}`))).items.map((item: { id: string }) => item.id)).toEqual([old.id]);
    expect(ok(await h.ana.send("GET", url("/service-records"))).items.map((item: { id: string }) => item.id)).toEqual([recent.id, old.id]);
  });

  it("RF-VEH-17 (sin kilómetros): cumplir un plan por kilómetros toma los de ese día, sin crear lectura", async () => {
    await read(20_000, day(-50));
    await read(25_000, day(-5));
    const { id } = await plan({ intervalKm: 10_000 });
    const saved = await record({ serviceDate: day(-20), servicePlanIds: [id] });
    expect(saved.odometerKm).toBe(20_000);
    expect(await readings()).toHaveLength(2);
    expect(ok(await h.ana.send("PATCH", url(`/service-records/${saved.id}`), { serviceDate: day(-2) })).odometerKm).toBe(25_000);
    expect(await readings()).toHaveLength(2);
    ok(await h.ana.send("PATCH", url(`/service-records/${saved.id}`), { odometerKm: 25_200 }));
    expect(await readings()).toHaveLength(3);
  });

  // ------------------------------------------------------------------ Desde el núcleo

  it("RF-VEH-17 c y RF-VEH-35: marcar el aviso deja UNA intervención mínima que cumple el plan, aunque se entregue dos veces", async () => {
    await read(50_000, day(-30));
    const { id } = await plan({ intervalKm: 15_000, intervalMonths: 1, baselineDate: day(-60), baselineOdometerKm: 49_000 });
    await mark(h.eva, id, "complete", { completedOn: day(-1) });
    const [event] = await h.outbox(home);
    if (!event) throw new Error("sin evento");
    await Promise.all([h.deliverRow(home, event), h.deliverRow(home, event)]);
    await h.deliver(home);
    const { items } = ok(await h.ana.send("GET", url("/service-records")));
    expect(items).toMatchObject([{ title: "Cambio de aceite", serviceDate: day(-1), odometerKm: 50_000, needsReview: true, amountCents: null, createdByMemberId: home.eva, plans: [{ id }] }]);
    expect(await readings()).toHaveLength(1);
    expect(await planNow(id)).toMatchObject({ lastDoneDate: day(-1), lastDoneOdometerKm: 50_000 });
    expect(await pending(id)).toHaveLength(1);
    expect(await h.activity(home, "vehicles.serviceRecord.recorded")).toMatchObject([{ actorMemberId: home.eva }]);
    // Completarla la da por revisada.
    expect(ok(await h.carlos.send("PATCH", url(`/service-records/${items[0].id}`), { amountCents: 8_000 }))).toMatchObject({ needsReview: false, cost: { status: "LINKED" } });
  });

  it("RF-VEH-17 c: marcado el mismo día del punto de partida, el ciclo avanza y no se queda sin avisos", async () => {
    const { id } = await plan({ intervalMonths: 1 });
    await mark(h.ana, id, "complete");
    await h.deliver(home);
    expect((await planRow(id)).cycleNumber).toBeGreaterThan(0);
    expect(await pending(id)).toMatchObject([{ dueDate: addToPlainDate(today, { months: 1 }) }]);
  });

  it("RF-VEH-17 c: si antes de llegar el evento se registra la intervención, el evento no hace nada", async () => {
    const { id } = await plan({ intervalMonths: 1, baselineDate: day(-60) });
    await mark(h.berta, id, "complete");
    await record({ servicePlanIds: [id] });
    await h.deliver(home);
    expect(ok(await h.ana.send("GET", url("/service-records"))).items).toHaveLength(1);
    // Omitido: el plan sigue vencido, sin otro aviso en este ciclo.
    const other = await plan({ title: "Frenos", intervalMonths: 1, baselineDate: day(-60) });
    await mark(h.berta, other.id, "skip");
    await h.deliver(home);
    await sync();
    expect((await planNow(other.id)).status).toBe("OVERDUE");
    expect(await pending(other.id)).toHaveLength(0);
  });

  // ------------------------------------------------------------------ Avisos y trabajo diario

  it("RF-VEH-36: repasarlo cada día no duplica recordatorios ni avisos", async () => {
    ok(await h.ana.send("PUT", url("/drivers"), { drivers: [{ memberId: home.ana }] }));
    await read(50_000, day(-100));
    await read(60_000);
    const { id } = await plan({ intervalKm: 3_000 });
    expect((await reminders(id))[0]?.dueDate).toBe(day(30));
    const seen: Array<[number, number]> = [];
    let total = 0;
    await h.onlyHome(home);
    for (let offset = 1; offset <= 36; offset += 1) {
      const now = zonedInstant(day(offset), "09:05", TZ);
      await refreshHousehold(h.source(home, zonedInstant(day(offset), "04:30", TZ)));
      await scanReminders({ now });
      await scanReminders({ now });
      const count = (await h.notices(home, "core.reminder.due")).length;
      if (count !== total) seen.push([offset, count - total]);
      total = count;
    }
    expect(await reminders(id)).toHaveLength(1);
    // Antelaciones de 14 y 3 días, el día y, después, lo que recuerde el núcleo: nunca dos el mismo día.
    expect(seen.slice(0, 3)).toEqual([[16, 1], [27, 1], [30, 1]]);
    expect(seen.every(([, count]) => count === 1)).toBe(true);
  });

  it("RF-VEH-16 y RF-VEH-17: quitar unos kilómetros mal escritos deja los que marcaba ese día, no los mismos", async () => {
    await read(60_000, day(-20));
    const { id } = await plan({ intervalKm: 15_000, baselineDate: day(-300), baselineOdometerKm: 45_000 });
    const { id: done } = await record({ servicePlanIds: [id], odometerKm: 600_000, serviceDate: day(-5) });
    ok(await h.ana.send("PATCH", url(`/service-records/${done}`), { odometerKm: null }));
    expect(await planNow(id)).toMatchObject({ lastDoneOdometerKm: 60_000, nextDueOdometerKm: 75_000 });
  });

  it("RF-VEH-14 (kilómetros añadidos después): la última vez sin kilómetros cuenta con los de ese día", async () => {
    await read(50_000, day(-200));
    const { id } = await plan({ intervalMonths: 12, baselineDate: day(-300) });
    const { id: done } = await record({ servicePlanIds: [id], serviceDate: day(-150) });
    await integrationDb().updateTable("vehicles_service_record").set({ odometerKm: null }).where("id", "=", done).execute();
    await read(80_000);
    await patchPlan(id, { intervalKm: 10_000, intervalMonths: null });
    expect(await planNow(id)).toMatchObject({ status: "OVERDUE", remainingKm: -20_000, needsReadings: false });
    expect(await pending(id)).toHaveLength(1);
  });

  it("RF-VEH-04 c y RF-VEH-36 a: recuperado con un plan vencido mientras estaba archivado, vuelve a avisar", async () => {
    const { id } = await plan({ intervalMonths: 1, baselineDate: day(-20) });
    ok(await h.ana.send("POST", url("/archive"), {}));
    // Pasan dos meses: la fecha del aviso queda atrás sin haber salido.
    await integrationDb().updateTable("vehicles_service_plan").set({ baselineDate: day(-80), lastDoneDate: day(-80) }).where("id", "=", id).execute();
    ok(await h.ana.send("POST", url("/restore"), {}));
    const [reminder] = await pending(id);
    expect(reminder?.dueDate !== null && (reminder?.dueDate ?? "") >= today).toBe(true);
  });

  it("RF-VEH-17 c: completar los kilómetros de la intervención mínima no da por hecho el mantenimiento siguiente", async () => {
    await read(50_000, day(-30));
    const { id } = await plan({ intervalKm: 15_000, intervalMonths: 1, baselineDate: day(-60), baselineOdometerKm: 49_000 });
    await mark(h.ana, id, "complete", { completedOn: day(-1) });
    await h.deliver(home);
    const [minimal] = ok(await h.ana.send("GET", url("/service-records"))).items;
    ok(await h.ana.send("PATCH", url(`/service-records/${minimal.id}`), { odometerKm: 50_700 }));
    const all = await reminders(id);
    expect(all.filter((row) => row.status === "DONE")).toHaveLength(1);
    expect(all.filter((row) => row.status === "PENDING")).toMatchObject([{ dueDate: addToPlainDate(day(-1), { months: 1 }) }]);
  });

  it("RF-VEH-17 c (sin entrega): el trabajo diario registra lo marcado con el módulo desactivado, una vez, y no lo omitido", async () => {
    const { id } = await plan({ intervalMonths: 1, baselineDate: day(-60) });
    const skipped = await plan({ title: "Frenos", intervalMonths: 1, baselineDate: day(-60) });
    await mark(h.berta, id, "complete");
    await mark(h.berta, skipped.id, "skip");
    await integrationDb().deleteFrom("core_event_outbox").where("householdId", "=", home.id).execute();
    await sync();
    await sync();
    expect(ok(await h.ana.send("GET", url("/service-records"))).items).toMatchObject([{ needsReview: true, createdByMemberId: home.berta, plans: [{ id }] }]);
    expect(await pending(id)).toHaveLength(1);
    expect(await pending(skipped.id)).toHaveLength(0);
  });

  it("RF-VEH-34 (trabajo diario): sin cambios no escribe nada y repara el que falte", async () => {
    await read(50_000, day(-100));
    await read(60_000);
    const { id } = await plan({ intervalKm: 15_000, intervalMonths: 12 });
    const shape = async () => (await reminders(id)).map((row) => [row.id, row.status, row.dueDate, row.updatedAt.getTime()]);
    const before = await shape();
    await sync();
    await sync();
    expect(await shape()).toEqual(before);
    await integrationDb().deleteFrom("core_reminder").where("refId", "=", id).execute();
    await sync();
    expect(await pending(id)).toHaveLength(1);
  });

  it("RF-VEH-32 b y c: los avisos van a los conductores y la baja del principal pasa al siguiente", async () => {
    ok(await h.ana.send("PUT", url("/drivers"), { drivers: [{ memberId: home.carlos, isPrimary: true }, { memberId: home.berta }] }));
    const { id } = await plan({ intervalMonths: 1 });
    expect((await pending(id))[0]?.assignees).toEqual([home.berta, home.carlos].sort());
    ok(await h.ana.send("DELETE", `/api/v1/households/${home.id}/members/${home.carlos}`));
    await h.deliver(home);
    const drivers = () => integrationDb().selectFrom("vehicles_driver").select(["memberId", "isPrimary"]).where("vehicleId", "=", car).execute();
    expect(await drivers()).toEqual([{ memberId: home.berta, isPrimary: true }]);
    expect((await pending(id))[0]?.assignees).toEqual([home.berta]);
    // Repetir la entrega no quita a nadie más.
    await onMemberLeft({ ...h.source(home), id: createId(), event: "core.member.left", payload: { memberId: home.carlos }, occurredAt: new Date() } as Parameters<typeof onMemberLeft>[0]);
    expect(await drivers()).toHaveLength(1);
  });

  // ------------------------------------------------------------------ Permisos y aislamiento

  it("RNF-VEH-03 (planes e intervenciones): lo de otro hogar o de otro vehículo es 404 en todas las rutas", async () => {
    const [p, r] = [await plan({ intervalMonths: 1 }), await record()];
    const sibling = await h.newVehicle(home, { name: "Moto", type: "MOTORCYCLE" });
    const foreign = await h.newHome();
    const foreignContact = await h.newContact(foreign, "Ajeno");
    const routes: Array<[string, string, unknown?]> = [["GET", "/service-plans"], ["POST", "/service-plans", { title: "X", intervalMonths: 1 }], ["GET", "/service-records"], ["POST", "/service-records", { title: "X" }]];
    const children: Array<[string, string, unknown?]> = [
      ["PATCH", `/service-plans/${p.id}`, { title: "X" }],
      ["DELETE", `/service-plans/${p.id}`],
      ["GET", `/service-records?servicePlanId=${p.id}`],
      ["POST", "/service-records", { title: "X", servicePlanIds: [p.id] }],
      ["GET", `/service-records/${r.id}`],
      ["PATCH", `/service-records/${r.id}`, { title: "X" }],
      ["DELETE", `/service-records/${r.id}`],
    ];
    for (const [method, rest, body] of [...routes, ...children]) expect((await h.ana.send(method, foreign.V(`/vehicles/${car}${rest}`), body)).status, `${method} ${rest}`).toBe(404);
    for (const [method, rest, body] of children) expect((await h.ana.send(method, url(rest, sibling), body)).status, `${method} ${rest}`).toBe(404);
    expect((await h.ana.send("POST", url("/service-records"), { title: "X", workshopContactId: foreignContact })).status).toBe(404);
    expect((await h.ana.send("PATCH", url(`/service-records/${r.id}`), { servicePlanIds: [createId()] })).status).toBe(404);
    expect(await planNow(p.id)).toMatchObject({ title: "Cambio de aceite" });
  });

  it("RNF-VEH-03 (permisos): MEMBER edita lo de cualquiera y borra lo suyo; LIMITED solo lee; archivado, nada", async () => {
    const [p, r] = [await plan({ intervalMonths: 1 }), await record()];
    ok(await h.carlos.send("PATCH", url(`/service-plans/${p.id}`), { notes: "Carlos" }));
    ok(await h.carlos.send("PATCH", url(`/service-records/${r.id}`), { description: "Carlos" }));
    expect((await h.carlos.send("DELETE", url(`/service-plans/${p.id}`))).status).toBe(403);
    expect((await h.carlos.send("DELETE", url(`/service-records/${r.id}`))).status).toBe(403);
    expect(ok(await h.carlos.send("GET", url(`/service-records/${r.id}`)))).toMatchObject({ canUpdate: true, canDelete: false });
    ok(await h.carlos.send("DELETE", url(`/service-plans/${(await plan({ intervalMonths: 1 }, h.carlos)).id}`)));
    ok(await h.carlos.send("DELETE", url(`/service-records/${(await record({}, h.carlos)).id}`)));
    expect(ok(await h.eva.send("GET", url(`/service-records/${r.id}`)))).toMatchObject({ canUpdate: false, canDelete: false });
    for (const [method, rest, body] of [["POST", "/service-plans", { title: "X", intervalMonths: 1 }], ["PATCH", `/service-plans/${p.id}`, { title: "X" }], ["DELETE", `/service-plans/${p.id}`], ["POST", "/service-records", { title: "X" }], ["PATCH", `/service-records/${r.id}`, { title: "X" }], ["DELETE", `/service-records/${r.id}`]] as const) {
      expect((await h.eva.send(method, url(rest), body)).status, `${method} ${rest}`).toBe(403);
    }
    ok(await h.ana.send("POST", url("/archive"), { reason: "SOLD" }));
    expect(await pending(p.id)).toHaveLength(0);
    expect((await h.ana.send("PATCH", url(`/service-plans/${p.id}`), { title: "X" })).json.code).toBe("VEHICLE_ARCHIVED");
    expect((await h.ana.send("DELETE", url(`/service-records/${r.id}`))).json.code).toBe("VEHICLE_ARCHIVED");
    ok(await h.ana.send("POST", url("/restore")));
    expect(await pending(p.id)).toHaveLength(1);
  });
});
