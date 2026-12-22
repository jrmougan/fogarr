import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { upload } from "@/core/attachments";
import { sumCostsBySubject } from "@/core/costs";
import { scanReminders } from "@/core/reminders";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { loadCurrentPolicies } from "@/modules/vehicles/server/insurance.service";
import { loadPendingRecheck } from "@/modules/vehicles/server/inspections.service";
import { refreshHousehold } from "@/modules/vehicles/server/refresh";
import { startVehiclesHarness, type Home, type Reply, type User, type VehiclesHarness } from "./vehicles.harness";

// ITV y seguros de Vehículos, de extremo a extremo y contra PostgreSQL REAL
// (docs/spec/05-vehiculos.md, apartados 3.5, 3.7, 3.8, 8.1, 8.2 y 9.2).

const TZ = "Europe/Madrid";
const today = todayIn(TZ, new Date());
const day = (days: number): PlainDate => addToPlainDate(today, { days });
const later = (date: PlainDate, delta: Parameters<typeof addToPlainDate>[1]) => addToPlainDate(date, delta);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");

describe.skipIf(!integrationDatabaseAvailable())("vehículos: ITV y seguros (PostgreSQL)", () => {
  let h: VehiclesHarness;
  let home: Home;
  let car: string;

  beforeAll(async () => {
    h = await startVehiclesHarness("fogarr_veh_oblig");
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
  const inspect = async (body: Record<string, unknown> = {}, user: User = h.ana, vehicle = car) => ok(await user.send("POST", url("/inspections", vehicle), { result: "FAVORABLE", ...body }), 201);
  const insurer = () => h.newContact(home, "Mutua", ["insurer"]);
  const insure = async (body: Record<string, unknown> = {}, user: User = h.ana) => ok(await user.send("POST", url("/insurance-policies"), { insurerContactId: await insurer(), startDate: day(-300), endDate: day(64), ...body }), 201);
  const setNext = async (nextInspectionDate: PlainDate | null) => ok(await h.ana.send("PATCH", home.V(`/vehicles/${car}`), { nextInspectionDate }));
  const vehicleRow = () => integrationDb().selectFrom("vehicles_vehicle").selectAll().where("id", "=", car).executeTakeFirstOrThrow();
  const next = async () => {
    const row = await vehicleRow();
    return [row.nextInspectionDate, row.nextInspectionSource];
  };
  const open = async (type: string, id: string) => (await h.reminders(type, id)).filter((row) => row.status === "PENDING");
  const mark = async (user: User, reminderId: string | undefined, body: Record<string, unknown> = {}) => ok(await user.send("POST", `/api/v1/households/${home.id}/reminders/${reminderId}/complete`, body));
  const needsDetails = () => h.notices(home, "vehicles.reminder.needsDetails");
  const attach = async () => (await upload(await h.contextOf(h.ana, home), new File([new Uint8Array(PDF)], "informe.pdf", { type: "application/pdf" }))).id;

  /** Días (desde hoy) en los que llega algún aviso, pasando el trabajo diario y el de avisos dos veces cada día. */
  async function noticeDays(until: number): Promise<number[]> {
    await h.onlyHome(home);
    ok(await h.ana.send("PUT", url("/drivers"), { drivers: [{ memberId: home.ana }] }));
    const days: number[] = [];
    let total = 0;
    for (let offset = 1; offset <= until; offset += 1) {
      await refreshHousehold(h.source(home, zonedInstant(day(offset), "04:30", TZ)));
      for (const at of ["09:05", "18:00"]) await scanReminders({ now: zonedInstant(day(offset), at, TZ) });
      const count = (await h.notices(home, "core.reminder.due")).length;
      for (; total < count; total += 1) days.push(offset);
    }
    return days;
  }

  // ------------------------------------------------------------------ ITV

  it("RF-VEH-20 b y RF-VEH-34: la fecha de la ficha avisa 30, 7 y 1 días antes y el mismo día, una sola vez cada uno", async () => {
    await setNext(day(35));
    expect(await h.reminders("vehicle", car)).toMatchObject([{ kind: "vehicles.itv", dedupeKey: `vehicles:itv:${car}:${day(35)}`, dueDate: day(35), titleKey: "vehicles.reminder.itv.ES", status: "PENDING" }]);
    expect(await noticeDays(35)).toEqual([5, 28, 34, 35]);
  });

  it("RF-VEH-21 y RF-VEH-26: una favorable propone la validez del perfil, cumple el aviso y crea el siguiente", async () => {
    ok(await h.ana.send("PATCH", home.V(`/vehicles/${car}`), { firstRegistrationDate: later(today, { years: -6 }), nextInspectionDate: day(10) }));
    const station = await h.newContact(home, "ITV Norte", ["inspectionStation"]);
    const report = await attach();
    const saved = await inspect({ odometerKm: 80_000, stationContactId: station, reportNumber: "A-1", documentAttachmentIds: [report], amountCents: 4_500 });
    // Se pasa diez días antes de que venza: la validez se suma al vencimiento (RF-VEH-20 e).
    const validUntil = later(day(10), { years: 2 });
    expect(saved).toMatchObject({ validUntilDate: validUntil, recheckByDate: null, isPendingRecheck: false, stationContact: { name: "ITV Norte" }, documentAttachmentIds: [report], cost: { description: "ITV · León", amountCents: 4_500, date: today, status: "LINKED" } });
    expect(await next()).toEqual([validUntil, "FROM_INSPECTION"]);
    expect((await h.reminders("vehicle", car)).map((row) => [row.dueDate, row.status, row.completedOn])).toEqual([[day(10), "DONE", today], [validUntil, "PENDING", null]]);
    // El informe lleva datos personales: no pasa al gasto.
    const cost = await h.costOf("inspection", saved.id);
    expect(await integrationDb().selectFrom("core_attachment_link").select("id").where("refModule", "=", "expenses").where("refId", "=", cost?.providerRefId ?? "").execute()).toHaveLength(0);
    // Los kilómetros crean lectura.
    expect(await vehicleRow()).toMatchObject({ currentOdometerKm: 80_000 });
  });

  it("RF-VEH-21 (corregir): editar o borrar recalcula la próxima fecha desde la última favorable y le devuelve su aviso", async () => {
    const first = await inspect({ inspectionDate: day(-700), validUntilDate: day(20) });
    expect(await next()).toEqual([day(20), "FROM_INSPECTION"]);
    const second = await inspect({ validUntilDate: day(700) });
    expect(await next()).toEqual([day(700), "FROM_INSPECTION"]);
    ok(await h.ana.send("PATCH", url(`/inspections/${second.id}`), { validUntilDate: day(710) }));
    expect(await next()).toEqual([day(710), "FROM_INSPECTION"]);
    // Retocar la antigua no mueve nada.
    ok(await h.ana.send("PATCH", url(`/inspections/${first.id}`), { reportNumber: "B-2" }));
    expect(await next()).toEqual([day(710), "FROM_INSPECTION"]);
    ok(await h.ana.send("DELETE", url(`/inspections/${second.id}`)));
    expect(await next()).toEqual([day(20), "FROM_INSPECTION"]);
    expect(await open("vehicle", car)).toMatchObject([{ dueDate: day(20), dedupeKey: `vehicles:itv:${car}:${day(20)}` }]);
    ok(await h.ana.send("DELETE", url(`/inspections/${first.id}`)));
    expect(await next()).toEqual([null, null]);
    expect(await open("vehicle", car)).toHaveLength(0);
  });

  it("RF-VEH-21 (fecha a mano): pasar la inspección manda sobre ella; corregir después no pisa una posterior", async () => {
    await setNext(day(30));
    // Vence antes que la puesta a mano: manda el informe.
    const saved = await inspect({ validUntilDate: day(20) });
    expect(await next()).toEqual([day(20), "FROM_INSPECTION"]);
    await setNext(day(400));
    ok(await h.ana.send("PATCH", url(`/inspections/${saved.id}`), { validUntilDate: day(25) }));
    expect(await next()).toEqual([day(400), "MANUAL"]);
    ok(await h.ana.send("DELETE", url(`/inspections/${saved.id}`)));
    expect(await next()).toEqual([day(400), "MANUAL"]);
    // Apuntar tarde una antigua, con otra más reciente, tampoco.
    await inspect({ validUntilDate: day(500) });
    await inspect({ inspectionDate: day(-900), validUntilDate: day(-100) });
    expect(await next()).toEqual([day(500), "FROM_INSPECTION"]);
  });

  it("RF-VEH-21 y RF-VEH-34 (apuntada por error): borrarla recupera la fecha puesta a mano y su aviso", async () => {
    await setNext(day(35));
    const { id } = await inspect({ validUntilDate: day(400) });
    ok(await h.ana.send("DELETE", url(`/inspections/${id}`)));
    expect(await next()).toEqual([day(35), "MANUAL"]);
    expect(await open("vehicle", car)).toMatchObject([{ dueDate: day(35) }]);
  });

  it("RF-VEH-20 y RF-VEH-34 (volver a una fecha ya cerrada): ponerla otra vez a mano vuelve a avisar", async () => {
    await setNext(day(35));
    await mark(h.ana, (await open("vehicle", car))[0]?.id);
    await setNext(day(50));
    await setNext(day(35));
    expect(await open("vehicle", car)).toMatchObject([{ dueDate: day(35) }]);
  });

  it("RF-VEH-21 (historial): apuntar una antigua ya caducada no quita la próxima fecha puesta a mano", async () => {
    await setNext(day(35));
    await inspect({ inspectionDate: day(-900), validUntilDate: day(-170) });
    expect(await next()).toEqual([day(35), "MANUAL"]);
    expect(await open("vehicle", car)).toMatchObject([{ dueDate: day(35) }]);
  });

  it("RF-VEH-21 (corregir la validez): el aviso cambia de fecha sin dar por pasada la siguiente", async () => {
    const { id } = await inspect({ validUntilDate: day(300) });
    ok(await h.ana.send("PATCH", url(`/inspections/${id}`), { validUntilDate: day(600) }));
    const all = await h.reminders("vehicle", car);
    expect(all.filter((row) => row.status === "DONE")).toHaveLength(0);
    expect(all.filter((row) => row.status === "PENDING")).toMatchObject([{ dueDate: day(600) }]);
  });

  it("RF-VEH-20 c (perfil genérico): sin propuesta ni validez, pasarla vacía la fecha que tocaba, no una lejana", async () => {
    ok(await h.ana.send("PUT", home.V("/settings"), { countryProfile: "GENERIC" }));
    await setNext(day(10));
    expect(await inspect()).toMatchObject({ validUntilDate: null });
    expect(await next()).toEqual([null, "FROM_INSPECTION"]);
    expect((await h.reminders("vehicle", car)).map((row) => row.status)).toEqual(["DONE"]);
    const bike = await h.newVehicle(home, { name: "Moto", type: "MOTORCYCLE", nextInspectionDate: day(500) });
    await inspect({ inspectionDate: day(-200) }, h.ana, bike);
    expect(await integrationDb().selectFrom("vehicles_vehicle").select("nextInspectionDate").where("id", "=", bike).executeTakeFirst()).toEqual({ nextInspectionDate: day(500) });
    expect(await inspect({ result: "UNFAVORABLE" })).toMatchObject({ recheckByDate: null });
  });

  it("RF-VEH-22: una no favorable pide repetirla en dos meses, no mueve la próxima fecha y la cierra una favorable posterior", async () => {
    await setNext(day(300));
    const failed = await inspect({ result: "UNFAVORABLE", inspectionDate: day(-5), defects: "Luces" });
    const recheckBy = later(day(-5), { months: 2 });
    expect(failed).toMatchObject({ recheckByDate: recheckBy, validUntilDate: null, isPendingRecheck: true });
    expect(await next()).toEqual([day(300), "MANUAL"]);
    expect(await h.reminders("inspection", failed.id)).toMatchObject([{ kind: "vehicles.itvRecheck", dedupeKey: `vehicles:itvRecheck:${failed.id}`, dueDate: recheckBy, status: "PENDING" }]);
    const ctx = await h.contextOf(h.ana, home);
    expect((await loadPendingRecheck(ctx, car))?.id).toBe(failed.id);

    // Suspender otra vez no alarga el plazo: corre desde la primera (art. 11.2).
    const again = await inspect({ result: "NEGATIVE", inspectionDate: day(-3) });
    expect(again.recheckByDate).toBe(recheckBy);
    ok(await h.ana.send("DELETE", url(`/inspections/${again.id}`)));

    const passed = await inspect({ inspectionDate: day(-1), validUntilDate: day(600) });
    expect(await loadPendingRecheck(ctx, car)).toBeNull();
    expect(ok(await h.ana.send("GET", url("/inspections"))).items.map((item: { id: string; isPendingRecheck: boolean }) => [item.id, item.isPendingRecheck])).toEqual([[passed.id, false], [failed.id, false]]);
    expect(await h.reminders("inspection", failed.id)).toMatchObject([{ status: "DONE", completedOn: day(-1) }]);
    // Borrar la favorable reabre lo pendiente, con su aviso.
    ok(await h.ana.send("DELETE", url(`/inspections/${passed.id}`)));
    expect(await open("inspection", failed.id)).toMatchObject([{ dueDate: recheckBy }]);
    ok(await h.ana.send("DELETE", url(`/inspections/${failed.id}`)));
    expect(await open("inspection", failed.id)).toHaveLength(0);
  });

  it("RF-VEH-21 (validación): fechas que no tocan a su resultado, exento y sección desactivada", async () => {
    const post = (body: Record<string, unknown>) => h.ana.send("POST", url("/inspections"), { result: "FAVORABLE", ...body });
    expect((await post({ recheckByDate: day(10) })).status).toBe(422);
    expect((await post({ result: "NEGATIVE", validUntilDate: day(10) })).status).toBe(422);
    expect((await post({ validUntilDate: day(-1) })).status).toBe(422);
    expect((await post({ inspectionDate: day(4) })).status).toBe(422);
    const saved = await inspect({ validUntilDate: day(50) });
    // De favorable a no favorable: cambia la fecha que lleva.
    expect(ok(await h.ana.send("PATCH", url(`/inspections/${saved.id}`), { result: "UNFAVORABLE" }))).toMatchObject({ validUntilDate: null, recheckByDate: later(today, { months: 2 }) });
    ok(await h.ana.send("PATCH", home.V(`/vehicles/${car}`), { isInspectionExempt: true }));
    expect((await post({})).json.code).toBe("SECTION_DISABLED");
    ok(await h.ana.send("PATCH", home.V(`/vehicles/${car}`), { isInspectionExempt: false, hasInspection: false }));
    expect((await post({})).json.code).toBe("SECTION_DISABLED");
    ok(await h.ana.send("DELETE", url(`/inspections/${saved.id}`)));
  });

  it("RF-VEH-35 (ITV): marcar el aviso pide los datos solo a quien lo marcó, una vez, y no si ya se registró", async () => {
    await setNext(day(3));
    await mark(h.eva, (await open("vehicle", car))[0]?.id);
    const [event] = await h.outbox(home);
    if (!event) throw new Error("sin evento");
    await h.deliverRow(home, event);
    await h.deliver(home);
    expect(await needsDetails()).toMatchObject([{ recipientMemberId: home.eva, titleKey: "vehicles.notification.needsDetails.inspection.title", params: { vehicle: "León" }, refType: "vehicle", refId: car }]);
    // Con la inspección registrada antes de que llegue, nada.
    await setNext(day(5));
    await mark(h.berta, (await open("vehicle", car))[0]?.id);
    await inspect({ validUntilDate: day(400) });
    await h.deliver(home);
    expect(await needsDetails()).toHaveLength(1);
    const failed = await inspect({ result: "NEGATIVE" });
    await mark(h.berta, (await open("inspection", failed.id))[0]?.id);
    await h.deliver(home);
    expect((await needsDetails()).filter((row) => row.recipientMemberId === home.berta)).toMatchObject([{ refType: "inspection", refId: failed.id }]);
  });

  // ------------------------------------------------------------------ Seguros

  it("RF-VEH-23: avisa 45, 30 y 7 días antes al tomador y pasa la prima a Gastos en la fecha de pago, que por defecto es hoy", async () => {
    const assistance = await h.newContact(home, "Grúas", ["roadsideAssistance"]);
    const policy = await insure({ endDate: day(50), policyNumber: "SECRETO-9", coverage: "COMPREHENSIVE_EXCESS", excessCents: 30_000, amountCents: 42_000, paymentFrequency: "SEMIANNUAL", policyholderMemberId: home.berta, assistanceContactId: assistance });
    expect(policy).toMatchObject({ isCurrent: true, insurerContact: { name: "Mutua" }, assistanceContact: { name: "Grúas" }, amountDeltaCents: null, warnings: [], cost: { description: "Seguro Mutua · León", date: day(0), amountCents: 42_000, status: "LINKED" } });
    expect(await h.reminders("insurancePolicy", policy.id)).toMatchObject([{ kind: "vehicles.insurance", dueDate: day(50), titleKey: "vehicles.reminder.insuranceOf", assignees: [home.berta] }]);
    expect(JSON.stringify([await h.reminders("insurancePolicy", policy.id), await h.activity(home, "vehicles.insurancePolicy.created")])).not.toContain("SECRETO-9");
    expect(await noticeDays(50)).toEqual([5, 20, 43, 50]);
    expect((await loadCurrentPolicies(await h.contextOf(h.ana, home), car)).map((item) => item.id)).toEqual([policy.id]);
  });

  it("RF-VEH-23 d: dos pólizas que se solapan se guardan, con aviso; las fechas al revés, no", async () => {
    await insure();
    const other = await insure({ startDate: day(64), endDate: day(400) });
    expect(other.warnings).toEqual(["POLICY_OVERLAP"]);
    expect(ok(await h.ana.send("PATCH", url(`/insurance-policies/${other.id}`), { startDate: day(65) })).warnings).toEqual([]);
    expect((await h.ana.send("PATCH", url(`/insurance-policies/${other.id}`), { endDate: day(65) })).status).toBe(422);
    expect((await h.ana.send("PATCH", url(`/insurance-policies/${other.id}`), { insurerContactId: null })).status).toBe(422);
    ok(await h.ana.send("PATCH", home.V(`/vehicles/${car}`), { hasInsurance: false }));
    expect((await h.ana.send("POST", url("/insurance-policies"), { insurerContactId: await insurer(), startDate: today, endDate: day(300) })).json.code).toBe("SECTION_DISABLED");
  });

  it("RF-VEH-24: renovar crea el periodo siguiente sin copiar la prima, cierra el aviso y no se repite", async () => {
    const policy = await insure({ startDate: "2025-01-01", endDate: "2025-12-31", amountCents: 40_000, policyNumber: "P-1", policyholderMemberId: home.carlos });
    const renew = (body: Record<string, unknown> = {}, id = policy.id) => h.ana.send("POST", url(`/insurance-policies/${id}/renew`), body);
    const [first, second] = await Promise.all([renew({ amountCents: 43_500 }), renew({ amountCents: 43_500 })]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const renewed = first.status === 201 ? first.json : second.json;
    expect(renewed).toMatchObject({ startDate: "2026-01-01", endDate: "2026-12-31", policyNumber: "P-1", amountCents: 43_500, amountDeltaCents: 3_500, previousPolicyId: policy.id, policyholderMemberId: home.carlos, warnings: [], cost: { status: "LINKED" } });
    expect(ok(await h.ana.send("GET", url("/insurance-policies"))).items).toHaveLength(2);
    expect((await h.reminders("insurancePolicy", policy.id)).map((row) => row.status)).toEqual(["DONE"]);
    expect(await open("insurancePolicy", renewed.id)).toMatchObject([{ dueDate: "2026-12-31" }]);
    expect(await h.activity(home, "vehicles.insurancePolicy.renewed")).toHaveLength(1);

    // Borrar la renovación devuelve el aviso a la anterior, que se puede renovar otra vez.
    ok(await h.ana.send("DELETE", url(`/insurance-policies/${renewed.id}`)));
    expect(await open("insurancePolicy", policy.id)).toMatchObject([{ dueDate: "2025-12-31" }]);
    expect(ok(await renew(), 201)).toMatchObject({ amountCents: null, amountDeltaCents: null, cost: null });
  });

  it("RF-VEH-24 a: el periodo siguiente dura lo mismo, en meses si los tiene justos", async () => {
    const cases = [
      ["2025-03-15", "2026-03-15", "2026-03-16", "2027-03-15"],
      ["2025-01-01", "2025-06-30", "2025-07-01", "2025-12-31"],
      ["2023-03-01", "2024-02-29", "2024-03-01", "2025-02-28"],
      ["2025-01-01", "2025-01-11", "2025-01-12", "2025-01-22"],
    ];
    for (const [startDate, endDate, from, to] of cases) {
      const { id } = await insure({ startDate, endDate });
      expect(ok(await h.ana.send("POST", url(`/insurance-policies/${id}/renew`), {}), 201)).toMatchObject({ startDate: from, endDate: to });
    }
  });

  it("RF-VEH-23 c, RF-VEH-24 (periodo futuro) y RF-VEH-41 b: el gasto se crea al renovar, con la fecha de pago, aunque la póliza empiece después, y cuenta en ese mes", async () => {
    const policy = await insure({ amountCents: 40_000, paidOn: day(-300) });
    expect(policy).toMatchObject({ paidOn: day(-300), cost: { date: day(-300) } });
    const renew = (body: Record<string, unknown>) => h.ana.send("POST", url(`/insurance-policies/${policy.id}/renew`), body);
    expect((await renew({ amountCents: 41_000, paidOn: day(2) })).status).toBe(422);
    const renewed = ok(await renew({ amountCents: 41_000 }), 201);
    expect(renewed).toMatchObject({ startDate: day(65), isCurrent: false, paidOn: today, cost: { status: "LINKED", amountCents: 41_000, date: today } });
    const costs = async () => ok(await h.ana.send("GET", url("/costs")));
    expect(await costs()).toMatchObject({ totalCents: 81_000, categories: [{ category: "INSURANCE", totalCents: 81_000, count: 2 }] });
    // Cambiar la vigencia no mueve el gasto; cambiar la fecha de pago, sí. Sin prima no hay fecha.
    expect(ok(await h.ana.send("PATCH", url(`/insurance-policies/${renewed.id}`), { startDate: day(66) }))).toMatchObject({ paidOn: today, cost: { date: today } });
    expect(ok(await h.ana.send("PATCH", url(`/insurance-policies/${renewed.id}`), { paidOn: day(-2) }))).toMatchObject({ paidOn: day(-2), cost: { status: "LINKED", date: day(-2) } });
    expect(ok(await h.ana.send("PATCH", url(`/insurance-policies/${renewed.id}`), { amountCents: null }))).toMatchObject({ amountCents: null, paidOn: null, cost: null });
  });

  it("RF-VEH-35 (seguro): marcar el aviso pide los datos, salvo si ya hay relevo", async () => {
    const policy = await insure();
    await mark(h.berta, (await open("insurancePolicy", policy.id))[0]?.id);
    await h.deliver(home);
    expect(await needsDetails()).toMatchObject([{ recipientMemberId: home.berta, titleKey: "vehicles.notification.needsDetails.insurance.title", refType: "insurancePolicy", refId: policy.id }]);
    const renewed = ok(await h.ana.send("POST", url(`/insurance-policies/${policy.id}/renew`), {}), 201);
    await mark(h.berta, (await open("insurancePolicy", renewed.id))[0]?.id);
    ok(await h.ana.send("POST", url(`/insurance-policies/${renewed.id}/renew`), {}), 201);
    await h.deliver(home);
    expect(await needsDetails()).toHaveLength(1);
  });

  // ------------------------------------------------------------------ Costes, permisos y aislamiento

  it("RF-VEH-41 y RF-VEH-39: los costes del año cuadran con los del núcleo y con los gastos enlazados", async () => {
    await insure({ amountCents: 40_000 });
    await inspect({ amountCents: 4_575, inspectionDate: day(-30), validUntilDate: day(600) });
    ok(await h.ana.send("POST", url("/service-records"), { title: "Embrague", kind: "REPAIR", amountCents: 61_003, serviceDate: day(-20) }), 201);
    const service = ok(await h.ana.send("POST", url("/service-records"), { title: "Aceite", amountCents: 9_999, serviceDate: day(-10) }), 201);
    ok(await h.ana.send("POST", url("/service-records"), { title: "Antigua", amountCents: 1_000, serviceDate: day(-500) }), 201);
    ok(await h.ana.send("PATCH", url(`/service-records/${service.id}`), { amountCents: 10_001 }));
    const costs = ok(await h.ana.send("GET", url("/costs")));
    expect(costs.to).toBe(today);
    expect(costs.totalCents).toBe(40_000 + 4_575 + 61_003 + 10_001);
    expect(Object.fromEntries(costs.categories.map((item: { category: string; totalCents: number }) => [item.category, item.totalCents]))).toEqual({ INSURANCE: 40_000, INSPECTION: 4_575, REPAIR: 61_003, SERVICE: 10_001 });
    const subject = { moduleId: "vehicles", entityType: "vehicle", entityId: car } as const;
    const ctx = await h.contextOf(h.ana, home);
    expect(await sumCostsBySubject(ctx, subject, { from: costs.from })).toEqual({ totalCents: costs.totalCents, count: 4 });
    const all = ok(await h.ana.send("GET", url("/costs?all=true"))).totalCents;
    const expenses = await integrationDb().selectFrom("expenses_expense").select("amountCents").where("householdId", "=", home.id).where("originModule", "=", "vehicles").execute();
    expect(expenses.reduce((sum, row) => sum + row.amountCents, 0)).toBe(all);
    expect((await sumCostsBySubject(ctx, subject)).totalCents).toBe(all);

    // Corregir el importe en Gastos llega a la copia del registro.
    const cost = await h.costOf("serviceRecord", service.id);
    ok(await h.ana.send("PATCH", `/api/v1/households/${home.id}/expenses/expenses/${cost?.providerRefId}`, { amountCents: 12_000 }));
    await h.deliver(home);
    expect(ok(await h.ana.send("GET", url(`/service-records/${service.id}`)))).toMatchObject({ amountCents: 12_000, cost: { amountCents: 12_000 } });
  });

  it("RF-NUC-174 y RF-VEH-41: un gasto imputado al vehículo suma una vez en su año y su mes, sigue al gasto y desaparece con él", async () => {
    const core = (rest: string) => `/api/v1/households/${home.id}${rest}`;
    ok(await h.ana.send("POST", url("/service-records"), { title: "Embrague", kind: "REPAIR", amountCents: 61_003, serviceDate: day(-20) }), 201);
    const spend = async (description: string, amountCents: number, date: PlainDate): Promise<string> => ok(await h.ana.send("POST", core("/expenses/expenses"), { description, amountCents, date }), 201).id;
    const [mats, old] = [await spend("Alfombrillas", 3_450, day(-5)), await spend("Baca", 9_900, day(-500))];
    const subject = { moduleId: "vehicles", entityType: "vehicle", entityId: car } as const;
    const allocate = (user: User, expenseId: string, entityId = car) => user.send("POST", core("/costs/allocate"), { expenseId, subject: { ...subject, entityId } });
    for (const id of [mats, mats, old]) ok(await allocate(h.ana, id));

    const costs = async (query = "") => ok(await h.ana.send("GET", url(`/costs${query}`)));
    const year = await costs();
    expect(year.totalCents).toBe(61_003 + 3_450);
    expect(year.categories).toEqual([{ category: "REPAIR", totalCents: 61_003, count: 1 }, { category: "ALLOCATED", totalCents: 3_450, count: 1 }]);
    expect(year.months.reduce((sum: number, month: { totalCents: number }) => sum + month.totalCents, 0)).toBe(year.totalCents);
    expect(year.entries[0]).toEqual({ entityType: "expense", entityId: mats, category: "ALLOCATED", date: day(-5), title: "Alfombrillas", amountCents: 3_450, path: `/expenses/${mats}` });
    expect((await costs("?all=true")).totalCents).toBe(61_003 + 3_450 + 9_900);
    expect((await costs(`?from=${day(-500)}&to=${day(-500)}`)).totalCents).toBe(9_900);
    const ctx = await h.contextOf(h.ana, home);
    expect((await sumCostsBySubject(ctx, subject)).totalCents).toBe(61_003 + 3_450 + 9_900);
    expect((await sumCostsBySubject(ctx, subject, { from: year.from })).totalCents).toBe(year.totalCents);

    // El gasto de un registro ya tiene origen: no se puede contar otra vez.
    const linked = await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", home.id).where("originModule", "=", "vehicles").executeTakeFirstOrThrow();
    expect(await allocate(h.ana, linked.id)).toMatchObject({ status: 409, json: { code: "EXPENSE_HAS_ORIGIN" } });

    ok(await h.ana.send("PATCH", core(`/expenses/expenses/${mats}`), { amountCents: 4_000, date: day(-6) }));
    await h.deliver(home);
    expect((await costs()).entries[0]).toMatchObject({ amountCents: 4_000, date: day(-6) });
    ok(await h.ana.send("DELETE", core(`/expenses/expenses/${mats}`)));
    await h.deliver(home);
    expect((await costs()).totalCents).toBe(61_003);
  });

  it("RF-NUC-174 (vehículos): se ofrecen los del garaje por nombre, matrícula o modelo, no los archivados ni los de otro hogar; `LIMITED` no imputa", async () => {
    const core = (rest: string) => `/api/v1/households/${home.id}${rest}`;
    const moto = await h.newVehicle(home, { name: "Moto", type: "MOTORCYCLE", make: "Honda", model: "Niña", plate: "1234 BCD" });
    const foreign = await h.newVehicle(await h.newHome());
    const targets = async (user: User, q = "") =>
      ok(await user.send("GET", core(`/costs/targets?q=${encodeURIComponent(q)}`))).items.flatMap((item: { ref: { moduleId: string; entityId: string } }) => (item.ref.moduleId === "vehicles" ? [item.ref.entityId] : []));
    expect(await targets(h.ana)).toEqual([car, moto]);
    for (const q of ["1234bcd", "34 BC", "honda", "nina"]) expect(await targets(h.carlos, q), q).toEqual([moto]);
    expect(await targets(h.eva)).toEqual([]);

    const { id: expenseId } = ok(await h.eva.send("POST", core("/expenses/expenses"), { description: "Casco", amountCents: 5_000 }), 201);
    const allocate = (user: User, entityId: string) => user.send("POST", core("/costs/allocate"), { expenseId, subject: { moduleId: "vehicles", entityType: "vehicle", entityId } });
    expect((await allocate(h.eva, moto)).status).toBe(403);
    expect((await allocate(h.ana, foreign)).status).toBe(404);
    ok(await allocate(h.ana, moto));
    ok(await h.ana.send("POST", home.V(`/vehicles/${moto}/archive`), { reason: "SOLD" }));
    expect(await targets(h.ana)).toEqual([car]);
    // Vendido, lo que ya se le imputó sigue en su historial.
    expect(ok(await h.ana.send("GET", url("/costs", moto))).totalCents).toBe(5_000);
  });

  it("RNF-VEH-03 (ITV y seguros): lo de otro hogar o de otro vehículo es 404 en todas las rutas", async () => {
    const [i, p] = [await inspect({ validUntilDate: day(90) }), await insure()];
    const sibling = await h.newVehicle(home, { name: "Moto", type: "MOTORCYCLE" });
    const foreign = await h.newHome();
    const foreignContact = await h.newContact(foreign, "Ajeno");
    const period = { startDate: today, endDate: day(300) };
    const routes: Array<[string, string, unknown?]> = [["GET", "/inspections"], ["POST", "/inspections", { result: "FAVORABLE" }], ["GET", "/insurance-policies"], ["POST", "/insurance-policies", { insurerContactId: foreignContact, ...period }], ["GET", "/costs"]];
    const children: Array<[string, string, unknown?]> = [
      ["GET", `/inspections/${i.id}`],
      ["PATCH", `/inspections/${i.id}`, { defects: "X" }],
      ["DELETE", `/inspections/${i.id}`],
      ["GET", `/insurance-policies/${p.id}`],
      ["PATCH", `/insurance-policies/${p.id}`, { notes: "X" }],
      ["DELETE", `/insurance-policies/${p.id}`],
      ["POST", `/insurance-policies/${p.id}/renew`, {}],
    ];
    for (const [method, rest, body] of [...routes, ...children]) expect((await h.ana.send(method, foreign.V(`/vehicles/${car}${rest}`), body)).status, `${method} ${rest}`).toBe(404);
    for (const [method, rest, body] of children) expect((await h.ana.send(method, url(rest, sibling), body)).status, `${method} ${rest}`).toBe(404);
    expect((await h.ana.send("POST", url("/inspections"), { result: "FAVORABLE", stationContactId: foreignContact })).status).toBe(404);
    expect((await h.ana.send("POST", url("/insurance-policies"), { insurerContactId: foreignContact, ...period })).status).toBe(404);
    expect((await h.ana.send("PATCH", url(`/insurance-policies/${p.id}`), { assistanceContactId: foreignContact })).status).toBe(404);
    expect((await h.ana.send("PATCH", url(`/insurance-policies/${p.id}`), { policyholderMemberId: foreign.berta })).status).toBe(422);
  });

  it("RNF-VEH-03 (permisos): MEMBER edita lo de cualquiera y borra lo suyo; LIMITED solo lee", async () => {
    const [i, p] = [await inspect({ validUntilDate: day(90) }), await insure()];
    ok(await h.carlos.send("PATCH", url(`/inspections/${i.id}`), { defects: "Nada" }));
    ok(await h.carlos.send("PATCH", url(`/insurance-policies/${p.id}`), { notes: "Nada" }));
    for (const rest of [`/inspections/${i.id}`, `/insurance-policies/${p.id}`]) {
      expect((await h.carlos.send("DELETE", url(rest))).status).toBe(403);
      expect(ok(await h.eva.send("GET", url(rest)))).toMatchObject({ canUpdate: false, canDelete: false });
      expect((await h.eva.send("PATCH", url(rest), { amountCents: 1 })).status).toBe(403);
      expect((await h.eva.send("DELETE", url(rest))).status).toBe(403);
    }
    expect((await h.eva.send("POST", url("/inspections"), { result: "FAVORABLE" })).status).toBe(403);
    expect((await h.eva.send("POST", url(`/insurance-policies/${p.id}/renew`), {})).status).toBe(403);
    ok(await h.carlos.send("DELETE", url(`/inspections/${(await inspect({}, h.carlos)).id}`)));
    const own = ok(await h.carlos.send("POST", url(`/insurance-policies/${p.id}/renew`), {}), 201);
    ok(await h.carlos.send("DELETE", url(`/insurance-policies/${own.id}`)));
    ok(await h.berta.send("DELETE", url(`/insurance-policies/${p.id}`)));
    expect(await open("insurancePolicy", p.id)).toHaveLength(0);
  });

  it("RF-VEH-38: la agenda enseña lo ya hecho, con enlace a su registro, y nada sale dos veces", async () => {
    await setNext(day(20));
    const record = ok(await h.ana.send("POST", url("/service-records"), { title: "Embrague", serviceDate: day(-3), amountCents: 5_000 }), 201);
    const passed = await inspect({ result: "UNFAVORABLE", inspectionDate: day(-2) });
    const agenda = async (user: User) => ok(await user.send("GET", `/api/v1/households/${home.id}/calendar?from=${day(-10)}&to=${day(90)}`));
    const { items, errors } = await agenda(h.ana);
    expect(errors).toEqual([]);
    const own = items.filter((item: { ref: { moduleId: string } | null }) => item.ref?.moduleId === "vehicles");
    expect(new Set(own.map((item: { id: string }) => item.id)).size).toBe(own.length);
    expect(own.map((item: { date: string; done?: boolean; ref: { entityId: string } }) => [item.date, item.done ?? false, item.ref.entityId])).toEqual([
      [day(-3), true, record.id],
      [day(-2), true, passed.id],
      [day(20), false, car],
      [passed.recheckByDate, false, passed.id],
    ]);
    expect(own[0].path).toContain(record.id);
    // En otro hogar de la misma persona, nada.
    const other = await h.newHome();
    expect(ok(await h.ana.send("GET", `/api/v1/households/${other.id}/calendar?from=${day(-10)}&to=${day(90)}`)).items).toEqual([]);
  });
});
