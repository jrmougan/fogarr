import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { pathOf } from "@/core/notifications";
import { nudgeOdometer } from "@/modules/vehicles/server/nudge.job";
import { startVehiclesHarness, type Home, type Reply, type User, type VehiclesHarness } from "./vehicles.harness";

// Averías, plantillas, aviso de lectura antigua, historial y «Papeles», de extremo a extremo y contra
// PostgreSQL REAL (docs/spec/05-vehiculos.md, apartados 3.2, 3.4, 3.8, 5 y 8.4).

const TZ = "Europe/Madrid";
const today = todayIn(TZ, new Date());
const day = (days: number): PlainDate => addToPlainDate(today, { days });

describe.skipIf(!integrationDatabaseAvailable())("vehículos: averías e historial (PostgreSQL)", () => {
  let h: VehiclesHarness;
  let home: Home;
  let car: string;

  beforeAll(async () => {
    h = await startVehiclesHarness("fogarr_veh_issues");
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
  const post = async (rest: string, body: Record<string, unknown>, user: User = h.ana, vehicle = car) => ok(await user.send("POST", url(rest, vehicle), body), 201);
  const patch = async (rest: string, body: Record<string, unknown>, user: User = h.ana) => ok(await user.send("PATCH", url(rest), body));
  const get = async (rest: string, user: User = h.ana) => ok(await user.send("GET", url(rest)));
  const report = (body: Record<string, unknown> = {}, user: User = h.ana) => post("/issues", { title: "Ruido al frenar", ...body }, user);
  const drive = async (...ids: string[]) => ok(await h.ana.send("PUT", url("/drivers"), { drivers: ids.map((memberId) => ({ memberId })) }));
  const reported = () => h.notices(home, "vehicles.issue.reported");
  const readings = () => integrationDb().selectFrom("vehicles_odometer_reading").select(["source", "readingDate", "odometerKm"]).where("vehicleId", "=", car).orderBy("readingDate").execute();

  // ------------------------------------------------------------------ Averías

  it("RF-VEH-18 a y c: la apunta un LIMITED y avisa a conductores, propietaria y administradora, menos a quien la apunta", async () => {
    await drive(home.carlos, home.eva);
    const issue = await report({ severity: "HIGH", occurredDate: day(-1), odometerKm: 50_000 }, h.eva);
    expect(issue).toMatchObject({ status: "OPEN", severity: "HIGH", occurredDate: day(-1), odometerKm: 50_000, resolvedDate: null, repairs: [], createdByMemberId: home.eva, canUpdate: true, canDelete: true, warnings: [] });
    const notices = await reported();
    expect(notices.map((row) => row.recipientMemberId).sort()).toEqual([home.ana, home.berta, home.carlos].sort());
    expect(notices[0]).toMatchObject({ refType: "issue", refId: issue.id, params: { vehicle: "León", title: "Ruido al frenar", member: { member: home.eva } } });
    const inbox = ok(await h.carlos.send("GET", `/api/v1/households/${home.id}/notifications`)).items;
    expect(inbox[0]).toMatchObject({ title: "Avería en León", body: "Eva ha avisado: Ruido al frenar" });
    expect(await readings()).toEqual([{ source: "ISSUE", readingDate: day(-1), odometerKm: 50_000 }]);
    // Editarla o cambiar su estado no vuelve a avisar.
    await patch(`/issues/${issue.id}`, { severity: "LOW", status: "IN_PROGRESS" });
    expect(await reported()).toHaveLength(3);
  });

  it("RF-VEH-18 b: las abiertas se ven en el garaje, la ficha y el resumen, de más a menos grave; las cerradas y las de un vehículo archivado, no", async () => {
    const low = await report({ title: "Luz", severity: "LOW" });
    const high = await report({ title: "No arranca", severity: "IMMOBILIZED" });
    const closed = await report({ title: "Pinchazo" });
    await patch(`/issues/${closed.id}`, { status: "DISMISSED" });
    const garage = async () => ok(await h.eva.send("GET", home.V("/vehicles"))).items[0];
    expect(await garage()).toMatchObject({ openIssueCount: 2 });
    expect((await get("", h.eva)).openIssues.map((issue: { id: string }) => issue.id)).toEqual([high.id, low.id]);
    const overview = ok(await h.eva.send("GET", home.V("/overview")));
    expect(overview.openIssues).toEqual([
      { id: high.id, vehicleId: car, vehicleName: "León", title: "No arranca", severity: "IMMOBILIZED", status: "OPEN", path: `/vehicles/${car}/issues/${high.id}` },
      { id: low.id, vehicleId: car, vehicleName: "León", title: "Luz", severity: "LOW", status: "OPEN", path: `/vehicles/${car}/issues/${low.id}` },
    ]);
    // La lista: primero las que siguen sin resolver, y filtradas.
    expect((await get("/issues")).items.map((issue: { id: string }) => issue.id)).toEqual([high.id, low.id, closed.id]);
    expect((await get("/issues?open=true")).items).toHaveLength(2);
    expect((await get("/issues?open=false")).items.map((issue: { id: string }) => issue.id)).toEqual([closed.id]);

    ok(await h.ana.send("POST", url("/archive"), {}));
    expect(await get("")).toMatchObject({ openIssueCount: 0, openIssues: [] });
    expect(ok(await h.ana.send("GET", home.V("/overview"))).openIssues).toEqual([]);
    expect((await h.ana.send("PATCH", url(`/issues/${low.id}`), { title: "Otra" })).json.code).toBe("VEHICLE_ARCHIVED");
  });

  it("RF-VEH-18 (lista por páginas): el cursor no repite ni salta ninguna", async () => {
    const ids: string[] = [];
    for (const index of [1, 2, 3, 4, 5]) ids.push((await report({ title: `Avería ${index}`, occurredDate: day(-index) })).id);
    await patch(`/issues/${ids[0]}`, { status: "RESOLVED" });
    const first = await get("/issues?limit=2");
    const second = await get(`/issues?limit=2&cursor=${first.nextCursor}`);
    const third = await get(`/issues?limit=2&cursor=${second.nextCursor}`);
    expect([...first.items, ...second.items, ...third.items].map((issue: { id: string }) => issue.id)).toEqual([...ids.slice(1), ids[0]]);
    expect(third.nextCursor).toBeNull();
  });

  it("RF-VEH-18 d: el mismo alta con id de cliente, repetida o a la vez, deja una avería y un aviso por persona; con otro contenido, 409", async () => {
    const id = createId();
    const body = { id, title: "Batería", odometerKm: 10_000 };
    const replies = await Promise.all(Array.from({ length: 6 }, () => h.eva.send("POST", url("/issues"), body)));
    expect(replies.map((reply) => reply.status)).toEqual(Array(6).fill(201));
    expect(new Set(replies.map((reply) => reply.json.id))).toEqual(new Set([id]));
    expect((await get("/issues")).items).toHaveLength(1);
    expect(await reported()).toHaveLength(2);
    expect(await readings()).toHaveLength(1);
    expect((await h.eva.send("POST", url("/issues"), { ...body, title: "Otra cosa" })).status).toBe(409);
    // Tras editarla, el reenvío sigue siendo el mismo alta.
    await patch(`/issues/${id}`, { title: "Batería muerta" });
    expect(await report(body, h.eva)).toMatchObject({ id, title: "Batería muerta" });
    // Y aunque el vehículo se archive mientras tanto.
    ok(await h.ana.send("POST", url("/archive"), {}));
    expect(await report(body, h.eva)).toMatchObject({ id });
    // El de otro hogar no se descubre.
    const other = await h.newHome();
    const reply = await h.ana.send("POST", other.V(`/vehicles/${await h.newVehicle(other)}/issues`), body);
    expect(reply.status).toBe(409);
    expect(reply.text).not.toContain("Batería");
  });

  it("RF-VEH-18 (permisos): un LIMITED cambia solo las suyas, y con acceso de lectura no apunta", async () => {
    const [hers, his] = [await report({}, h.eva), await report({}, h.carlos)];
    expect(await get(`/issues/${his.id}`, h.eva)).toMatchObject({ canUpdate: false, canDelete: false });
    expect((await h.eva.send("PATCH", url(`/issues/${his.id}`), { status: "RESOLVED" })).status).toBe(403);
    expect((await h.eva.send("DELETE", url(`/issues/${his.id}`))).status).toBe(403);
    await patch(`/issues/${hers.id}`, { status: "RESOLVED" }, h.eva);
    await patch(`/issues/${hers.id}`, { status: "OPEN" }, h.carlos);
    ok(await h.eva.send("DELETE", url(`/issues/${hers.id}`)));
    await integrationDb().insertInto("core_member_module_access").values({ householdId: home.id, memberId: home.eva, moduleId: "vehicles", access: "READ" }).execute();
    expect((await h.eva.send("POST", url("/issues"), { title: "No puedo" })).status).toBe(403);
    expect((await h.eva.send("GET", url("/issues"))).status).toBe(200);
  });

  it("RF-VEH-18 (aislamiento): lo de otro hogar o de otro vehículo es 404 en todas las rutas", async () => {
    const issue = await report();
    const second = await h.newVehicle(home, { name: "Ibiza" });
    const other = await h.newHome();
    const foreign = await h.newVehicle(other);
    const paths = [url(`/issues/${issue.id}`, second), other.V(`/vehicles/${foreign}/issues/${issue.id}`), other.V(`/vehicles/${car}/issues/${issue.id}`)];
    for (const path of paths) {
      expect((await h.ana.send("GET", path)).status).toBe(404);
      expect((await h.ana.send("PATCH", path, { title: "x" })).status).toBe(404);
      expect((await h.ana.send("DELETE", path)).status).toBe(404);
      expect((await h.ana.send("POST", `${path}/attachments`, { attachmentId: createId() })).status).toBe(404);
    }
    expect((await h.ana.send("GET", other.V(`/vehicles/${car}/issues`))).status).toBe(404);
    expect((await h.ana.send("POST", other.V(`/vehicles/${car}/issues`), { title: "x" })).status).toBe(404);
    for (const rest of ["timeline", "papers"]) expect((await h.ana.send("GET", other.V(`/vehicles/${car}/${rest}`))).status).toBe(404);
    // Reparar una avería de otro vehículo, tampoco.
    expect((await h.ana.send("POST", url("/service-records", second), { title: "Arreglo", issueId: issue.id })).status).toBe(404);
  });

  it("RF-VEH-18 (fechas y kilómetros): ni futura, ni resuelta antes de ocurrir, ni kilómetros sin cuentakilómetros; borrarla se lleva su lectura", async () => {
    expect((await h.ana.send("POST", url("/issues"), { title: "x", occurredDate: day(3) })).status).toBe(422);
    const issue = await report({ occurredDate: day(-5), odometerKm: 1_000 });
    expect((await h.ana.send("PATCH", url(`/issues/${issue.id}`), { resolvedDate: day(-1) })).status).toBe(422);
    expect((await h.ana.send("PATCH", url(`/issues/${issue.id}`), { status: "RESOLVED", resolvedDate: day(-6) })).status).toBe(422);
    expect(await patch(`/issues/${issue.id}`, { status: "RESOLVED", resolvedDate: day(-2) })).toMatchObject({ resolvedDate: day(-2) });
    expect((await h.ana.send("PATCH", url(`/issues/${issue.id}`), { occurredDate: day(-1) })).status).toBe(422);
    await patch(`/issues/${issue.id}`, { odometerKm: 1_200, occurredDate: day(-4) });
    expect(await readings()).toEqual([{ source: "ISSUE", readingDate: day(-4), odometerKm: 1_200 }]);
    ok(await h.ana.send("DELETE", url(`/issues/${issue.id}`)));
    expect(await readings()).toEqual([]);
    expect(await get("")).toMatchObject({ currentOdometerKm: null });
    const bike = await h.newVehicle(home, { type: "BICYCLE", name: "Bici" });
    expect((await h.ana.send("POST", url("/issues", bike), { title: "Cadena", odometerKm: 5 })).json.code).toBe("SECTION_DISABLED");
  });

  it("RF-VEH-18 (fotos): se enlazan al alta o después, repetir no duplica y borrarla las suelta", async () => {
    const [one, two] = [await h.eva.upload(home), await h.eva.upload(home)];
    const issue = await report({ photoAttachmentIds: [one] }, h.eva);
    for (let time = 0; time < 2; time += 1) ok(await h.eva.send("POST", url(`/issues/${issue.id}/attachments`), { attachmentId: two }));
    expect((await get(`/issues/${issue.id}`)).photoAttachmentIds).toEqual([one, two]);
    expect(await patch(`/issues/${issue.id}`, { photoAttachmentIds: [two] })).toMatchObject({ photoAttachmentIds: [two] });
    ok(await h.eva.send("DELETE", url(`/issues/${issue.id}`)));
    expect(await integrationDb().selectFrom("core_attachment_link").select("id").where("refId", "=", issue.id).execute()).toEqual([]);
  });

  // ------------------------------------------------------------------ Reparación

  it("RF-VEH-19 a: la reparación resuelve la avería en su fecha, y cada una enseña a la otra con su coste", async () => {
    const issue = await report({ occurredDate: day(-10) });
    const record = await post("/service-records", { title: "Pastillas nuevas", issueId: issue.id, serviceDate: day(-3), amountCents: 18_000 });
    expect(record).toMatchObject({ kind: "REPAIR", issue: { id: issue.id, title: "Ruido al frenar" } });
    expect(await get(`/issues/${issue.id}`)).toMatchObject({ status: "RESOLVED", resolvedDate: day(-3), repairs: [{ id: record.id, title: "Pastillas nuevas", serviceDate: day(-3), amountCents: 18_000 }] });
    expect((await h.activity(home, "vehicles.issue.statusChanged")).map((row) => row.changes)).toEqual([{ status: { from: "OPEN", to: "RESOLVED" } }]);
    // Corregir el día de la reparación corrige el de la solución.
    await patch(`/service-records/${record.id}`, { serviceDate: day(-2) });
    expect(await get(`/issues/${issue.id}`)).toMatchObject({ status: "RESOLVED", resolvedDate: day(-2) });
  });

  it("RF-VEH-19 b: reabrirla no borra la reparación, y editar la reparación no la vuelve a cerrar; otra reparación, sí", async () => {
    const issue = await report({ occurredDate: day(-10) });
    const record = await post("/service-records", { title: "Pastillas", issueId: issue.id });
    expect(await patch(`/issues/${issue.id}`, { status: "OPEN" })).toMatchObject({ status: "OPEN", resolvedDate: null, repairs: [{ id: record.id }] });
    await patch(`/service-records/${record.id}`, { issueId: issue.id, serviceDate: day(-1), title: "Pastillas y discos" });
    expect(await get(`/issues/${issue.id}`)).toMatchObject({ status: "OPEN", resolvedDate: null });
    await post("/service-records", { title: "Latiguillo", issueId: issue.id });
    expect(await get(`/issues/${issue.id}`)).toMatchObject({ status: "RESOLVED", resolvedDate: today, repairs: [{ title: "Latiguillo" }, { title: "Pastillas y discos" }] });
  });

  it("RF-VEH-19 (enlazar después): asociar una intervención resuelve; soltarla o borrar una de las dos conserva la otra", async () => {
    const issue = await report();
    const record = await post("/service-records", { title: "Revisión" });
    expect(record).toMatchObject({ kind: "MAINTENANCE", issue: null });
    expect(await patch(`/service-records/${record.id}`, { issueId: issue.id })).toMatchObject({ issue: { id: issue.id } });
    expect(await get(`/issues/${issue.id}`)).toMatchObject({ status: "RESOLVED" });
    expect(await patch(`/service-records/${record.id}`, { issueId: null })).toMatchObject({ issue: null });
    expect(await get(`/issues/${issue.id}`)).toMatchObject({ status: "RESOLVED", repairs: [] });
    await patch(`/service-records/${record.id}`, { issueId: issue.id });
    ok(await h.ana.send("DELETE", url(`/issues/${issue.id}`)));
    expect(await get(`/service-records/${record.id}`)).toMatchObject({ issue: null });
    const again = await report();
    await patch(`/service-records/${record.id}`, { issueId: again.id });
    ok(await h.ana.send("DELETE", url(`/service-records/${record.id}`)));
    expect(await get(`/issues/${again.id}`)).toMatchObject({ status: "RESOLVED", repairs: [] });
  });

  // ------------------------------------------------------------------ Plantillas

  it("RF-VEH-15 a y d: un eléctrico no recibe aceite, bujías ni correa, y los nombres llegan traducidos", async () => {
    const list = async (query: string) => ok(await h.eva.send("GET", home.V(`/service-templates?${query}`))).items as Array<{ key: string; name: string; intervalKm: number | null }>;
    const keys = (items: Array<{ key: string }>) => items.map((item) => item.key);
    const petrol = await list("type=CAR");
    expect(petrol).toContainEqual({ key: "engineOil", name: "Aceite y filtro de aceite", intervalKm: 15_000, intervalMonths: 12 });
    const electric = keys(await list("type=CAR&fuelType=ELECTRIC"));
    expect(electric).toContain("tyres");
    for (const key of ["engineOil", "sparkPlugs", "timingBelt"]) expect(electric).not.toContain(key);
    expect((await list("type=CAR&tracksOdometer=false")).every((item) => item.intervalKm === null)).toBe(true);
    expect(keys(await list("type=BICYCLE"))).toEqual(["bikeService", "bikeChain", "bikeBrakes"]);
  });

  it("RF-VEH-15 b: el alta crea los planes elegidos, con los intervalos cambiados y desde los kilómetros de hoy; si uno no vale, no se crea nada", async () => {
    const created = ok(
      await h.carlos.send("POST", home.V("/vehicles"), {
        type: "CAR",
        name: "Ibiza",
        currentOdometerKm: 40_000,
        plans: [{ title: "Aceite", intervalKm: 10_000, intervalMonths: 12 }, { title: "Líquido de frenos", intervalMonths: 24 }],
      }),
      201,
    );
    const plans = (await h.ana.send("GET", url("/service-plans", created.id))).json.items;
    expect(plans.map((plan: { title: string; nextDueOdometerKm: number | null }) => [plan.title, plan.nextDueOdometerKm]).sort()).toEqual([["Aceite", 50_000], ["Líquido de frenos", null]]);
    expect(await h.reminders("servicePlan", plans[0].id)).toHaveLength(1);
    const before = ok(await h.ana.send("GET", home.V("/vehicles"))).items.length;
    expect((await h.ana.send("POST", home.V("/vehicles"), { type: "CAR", name: "Sin kilómetros", plans: [{ title: "Aceite", intervalKm: 10_000 }] })).json.code).toBe("PLAN_REQUIRES_ODOMETER");
    expect((await h.ana.send("POST", home.V("/vehicles"), { type: "CAR", name: "Sin intervalo", plans: [{ title: "Aceite" }] })).status).toBe(422);
    expect(ok(await h.ana.send("GET", home.V("/vehicles"))).items).toHaveLength(before);
  });

  // ------------------------------------------------------------------ Lectura antigua

  const nudge = (offset: number) => nudgeOdometer({}, { id: "prueba", now: zonedInstant(day(offset), "09:00", TZ), signal: new AbortController().signal } as Parameters<typeof nudgeOdometer>[1]);
  const stale = () => h.notices(home, "vehicles.odometer.stale");
  const kmPlan = () => post("/service-plans", { title: "Aceite", intervalKm: 15_000 });
  const setNudgeDays = async (odometerNudgeDays: number) => ok(await h.ana.send("PUT", home.V("/settings"), { odometerNudgeDays }));

  it("RF-VEH-07c a: avisa al conductor principal como mucho una vez cada N días, aunque el trabajo se repita", async () => {
    await drive(home.carlos, home.eva);
    await post("/odometer-readings", { odometerKm: 10_000 });
    await kmPlan();
    await setNudgeDays(10);
    const days: number[] = [];
    for (let offset = 1; offset <= 45; offset += 1) {
      const before = (await stale()).length;
      await Promise.all([nudge(offset), nudge(offset)]);
      if ((await stale()).length > before) days.push(offset);
    }
    expect(days).toEqual([11, 21, 31, 41]);
    const notice = (await stale()).find((row) => (row.params as { days?: number }).days === 10);
    expect(notice).toMatchObject({ recipientMemberId: home.carlos, refType: "odometer", refId: car, params: { vehicle: "León", days: 10 } });
    // RF-VEH-07c b: abre el formulario de lectura.
    expect(pathOf(home.id, { moduleId: "vehicles", entityType: "odometer", entityId: car })).toBe(`/h/${home.id}/vehicles/${car}/odometer?new=1`);
    // Con otro periodo tampoco se adelanta.
    await setNudgeDays(30);
    await nudge(46);
    expect(await stale()).toHaveLength(4);
  });

  it("RF-VEH-07c: nunca sin planes por kilómetros, con lectura reciente, archivado, sin cuentakilómetros o con N = 0", async () => {
    await post("/odometer-readings", { odometerKm: 10_000 });
    await post("/service-plans", { title: "Frenos", intervalMonths: 24 });
    await nudge(100);
    expect(await stale()).toHaveLength(0);
    const plan = await kmPlan();
    await nudge(60);
    expect(await stale()).toHaveLength(0);
    await setNudgeDays(0);
    await nudge(100);
    await setNudgeDays(60);
    await patch(`/service-plans/${plan.id}`, { isActive: false });
    await nudge(100);
    await patch(`/service-plans/${plan.id}`, { isActive: true });
    await patch("", { tracksOdometer: false });
    await nudge(100);
    await patch("", { tracksOdometer: true });
    ok(await h.ana.send("POST", url("/archive"), {}));
    await nudge(100);
    expect(await stale()).toHaveLength(0);
    ok(await h.ana.send("POST", url("/restore"), {}));
    // Sin conductores, a todos.
    await nudge(61);
    expect(await stale()).toHaveLength(4);
  });

  it("RF-VEH-07c a (periodos largos): al borrarse el aviso de la bandeja no se repite dentro del mismo periodo", async () => {
    await drive(home.ana);
    await post("/odometer-readings", { odometerKm: 10_000 });
    await kmPlan();
    await setNudgeDays(200);
    await nudge(203);
    expect(await stale()).toHaveLength(1);
    await integrationDb().deleteFrom("core_notification").where("householdId", "=", home.id).execute();
    await nudge(295);
    expect(await stale()).toHaveLength(0);
    await nudge(405);
    expect(await stale()).toHaveLength(1);
  });

  // ------------------------------------------------------------------ Historial y papeles

  /** Uno de cada cosa. */
  async function everything() {
    const insurer = await h.newContact(home, "Mutua", ["insurer"]);
    await post("/odometer-readings", { odometerKm: 1_000, readingDate: day(-100), note: "Al recogerlo" });
    const refuel = await post("/refuels", { refuelDate: day(-90), quantityMilli: 40_000, amountCents: 6_000, odometerKm: 1_500, station: "Repsol" });
    const issue = await report({ occurredDate: day(-80), odometerKm: 1_600 });
    const record = await post("/service-records", { title: "Pastillas", issueId: issue.id, serviceDate: day(-70), amountCents: 9_000 });
    const inspection = await post("/inspections", { result: "FAVORABLE", inspectionDate: day(-60), amountCents: 4_500 });
    const policy = await post("/insurance-policies", { insurerContactId: insurer, startDate: day(-40), endDate: day(300), amountCents: 30_000, paidOn: day(-50) });
    const tax = await post("/tax-payments", { year: Number(today.slice(0, 4)), amountCents: 7_000, paidOn: day(-45) });
    await post("/tax-payments", { year: Number(today.slice(0, 4)) + 2, dueDate: day(400) });
    const fine = await post("/fines", { offenseDate: day(-30), description: "Aparcar mal", fullAmountCents: 20_000 });
    const other = await post("/other-costs", { costDate: day(-20), description: "Peaje A-6", kind: "TOLL", amountCents: 1_200 });
    return { refuel, issue, record, inspection, policy, tax, fine, other };
  }

  it("Historial unificado (apartado 5): todos los tipos, cada uno en su fecha y una sola vez, sin el impuesto pendiente ni las lecturas de otro registro", async () => {
    const { refuel, issue, record, inspection, policy, tax, fine, other } = await everything();
    const { items, nextCursor } = await get("/timeline", h.eva);
    expect(nextCursor).toBeNull();
    const year = today.slice(0, 4);
    expect(items).toEqual([
      { kind: "OTHER_COST", id: other.id, date: day(-20), title: "Peaje A-6", subtitle: "Peaje", amountCents: 1_200, odometerKm: null, path: `/vehicles/${car}/other-costs/${other.id}` },
      { kind: "FINE", id: fine.id, date: day(-30), title: "Multa", subtitle: "Pendiente", amountCents: null, odometerKm: null, path: `/vehicles/${car}/fines/${fine.id}` },
      { kind: "TAX", id: tax.id, date: day(-45), title: `IVTM ${year}`, subtitle: null, amountCents: 7_000, odometerKm: null, path: `/vehicles/${car}/taxes/${tax.id}` },
      { kind: "INSURANCE", id: policy.id, date: day(-50), title: "Seguro", subtitle: "Mutua", amountCents: 30_000, odometerKm: null, path: `/vehicles/${car}/insurance/${policy.id}` },
      { kind: "INSPECTION", id: inspection.id, date: day(-60), title: "ITV", subtitle: "Favorable", amountCents: 4_500, odometerKm: null, path: `/vehicles/${car}/inspections/${inspection.id}` },
      { kind: "SERVICE", id: record.id, date: day(-70), title: "Pastillas", subtitle: "Reparación", amountCents: 9_000, odometerKm: null, path: `/vehicles/${car}/service-records/${record.id}` },
      { kind: "ISSUE", id: issue.id, date: day(-80), title: "Ruido al frenar", subtitle: "Resuelta", amountCents: null, odometerKm: 1_600, path: `/vehicles/${car}/issues/${issue.id}` },
      { kind: "REFUEL", id: refuel.id, date: day(-90), title: "Repostaje", subtitle: "Repsol", amountCents: 6_000, odometerKm: 1_500, path: `/vehicles/${car}/refuels/${refuel.id}` },
      { kind: "ODOMETER", id: expect.any(String), date: day(-100), title: "Lectura", subtitle: "Al recogerlo", amountCents: null, odometerKm: 1_000, path: `/vehicles/${car}/odometer` },
    ]);
    for (const item of items) expect((await get(`/timeline?kind=${item.kind}`)).items).toEqual([item]);
  });

  it("Historial unificado (páginas): orden estable con muchas del mismo día, aunque se borre la última vista y se apunte otra entre medias", async () => {
    for (let index = 0; index < 4; index += 1) {
      await post("/other-costs", { description: `Lavado ${index}`, amountCents: 100 });
      await report({ title: `Avería ${index}` });
    }
    const all = (await get("/timeline")).items as Array<{ id: string }>;
    expect(all).toHaveLength(8);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await get(`/timeline?limit=3${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      seen.push(...page.items.map((item: { id: string }) => item.id));
      cursor = page.nextCursor;
      const last = page.items.at(-1);
      if (cursor !== null && seen.length === 3) {
        ok(await h.ana.send("DELETE", url(last.kind === "ISSUE" ? `/issues/${last.id}` : `/other-costs/${last.id}`)));
        await report({ title: "Apuntada entre medias" });
      }
    } while (cursor !== null);
    expect(seen).toEqual(all.map((item) => item.id));
    expect((await h.ana.send("GET", url("/timeline?cursor=nada"))).status).toBe(422);
    expect((await h.ana.send("GET", url("/timeline?cursor=2026-99-99_1_abc"))).status).toBe(422);
  });

  it("RF-VEH-31 b: fija el permiso de circulación, la ficha técnica y la póliza vigente; lo demás, por origen y sin repetir", async () => {
    const insurer = await h.newContact(home, "Mutua", ["insurer"]);
    const document = async (title: string, kind: string, extra: Record<string, unknown> = {}) =>
      ok(await h.ana.send("POST", `/api/v1/households/${home.id}/documents`, { title, kind, subject: { moduleId: "vehicles", entityType: "vehicle", entityId: car }, attachmentIds: [await h.ana.upload(home)], ...extra }), 201);
    const manual = await document("Manual", "manual");
    const sheet = await document("Ficha", "vehicles.technicalSheet");
    const permit = await document("Permiso", "vehicles.registrationCertificate");
    const oldPolicy = await document("Póliza vieja", "policy", { expiresOn: day(-1) });
    const files = async () => [await h.ana.upload(home)];
    const current = await post("/insurance-policies", { insurerContactId: insurer, startDate: day(-40), endDate: day(300), documentAttachmentIds: await files() });
    const past = await post("/insurance-policies", { insurerContactId: insurer, startDate: day(-400), endDate: day(-41), documentAttachmentIds: await files() });
    const invoice = await post("/service-records", { title: "Pastillas", serviceDate: day(-70), invoiceAttachmentIds: await files(), photoAttachmentIds: await files() });
    await post("/service-records", { title: "Sin papeles" });
    const fine = await post("/fines", { offenseDate: day(-30), description: "Aparcar mal", fullAmountCents: 20_000, documentAttachmentIds: await files() });
    const tax = await post("/tax-payments", { year: 2025, amountCents: 7_000, paidOn: day(-10), receiptAttachmentIds: await files() });
    const papers = await get("/papers", h.carlos);
    const ids = (list: Array<{ entityId: string }>) => list.map((paper) => paper.entityId);
    expect(ids(papers.pinned)).toEqual([permit.id, sheet.id, current.id]);
    expect(ids(papers.documents)).toEqual([oldPolicy.id, manual.id]);
    expect(ids(papers.records)).toEqual([tax.id, fine.id, invoice.id, past.id]);
    expect(papers.records[2]).toMatchObject({ moduleId: "vehicles", entityType: "serviceRecord", title: "Pastillas", date: day(-70), path: `/vehicles/${car}/service-records/${invoice.id}` });
    expect(papers.records[2].attachments).toHaveLength(2);
    expect(papers.pinned[0]).toMatchObject({ moduleId: "core", entityType: "document", title: "Permiso", path: `/documents?open=${permit.id}` });
    expect(papers.pinned[2].title).toBe("Seguro · Mutua");
  });
});
