import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { upload } from "@/core/attachments";
import { ALL_TABLES } from "@/core/db/tables";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { startVehiclesHarness, type Home, type Reply, type User, type VehiclesHarness } from "./vehicles.harness";

// Borrado definitivo de un vehículo (docs/spec/05-vehiculos.md, RF-VEH-05), contra PostgreSQL REAL: se
// mira tabla por tabla que no quede nada suyo ni se toque lo de otro.

const today = todayIn("Europe/Madrid", new Date());
const day = (days: number): PlainDate => addToPlainDate(today, { days });
const YEAR = Number(today.slice(0, 4));
/** Las del módulo. Una tabla nueva entra sola. */
const TABLES = ALL_TABLES.filter((name) => name.startsWith("vehicles_"));

describe.skipIf(!integrationDatabaseAvailable())("vehículos: borrado definitivo (PostgreSQL)", () => {
  let h: VehiclesHarness;
  let home: Home;
  let turn = 0;

  beforeAll(async () => {
    h = await startVehiclesHarness("fogarr_veh_remove");
  });
  afterAll(async () => h?.stop());
  beforeEach(async () => {
    home = await h.newHome();
  });

  const db = integrationDb;
  const ok = (reply: Reply, status = 200) => {
    expect(reply.status, reply.text).toBe(status);
    return reply.json;
  };
  const H = (rest: string) => `/api/v1/households/${home.id}${rest}`;
  const remove = (vehicle: string, body: Record<string, unknown> = {}, user: User = h.ana, where: Home = home) =>
    user.send("DELETE", where.V(`/vehicles/${vehicle}`), { confirmName: "León", ...body });
  const post = async (vehicle: string, rest: string, body: Record<string, unknown>) => ok(await h.ana.send("POST", home.V(`/vehicles/${vehicle}${rest}`), body), 201);

  /** Un coche con uno de cada cosa, todo con ficheros y con sus gastos. */
  async function fullCar(name = "León") {
    // Las subidas tienen un límite por persona y minuto: se reparten entre dos.
    turn += 1;
    const ctx = await h.contextOf(turn % 2 === 0 ? h.ana : h.berta, home);
    const file = async () => (await upload(ctx, new File([`%PDF-1.4\n% ${createId()}\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`], "papel.pdf", { type: "application/pdf" }))).id;
    const insurer = await h.newContact(home, `Mutua ${createId()}`, ["insurer"]);
    const car = await h.newVehicle(home, { name, currentOdometerKm: 10_000, plans: [{ title: "Aceite", intervalKm: 10_000, intervalMonths: 12 }] });
    ok(await h.ana.send("PUT", home.V(`/vehicles/${car}/drivers`), { drivers: [{ memberId: home.ana }, { memberId: home.carlos }] }));
    const refuel = await post(car, "/refuels", { quantityMilli: 40_000, amountCents: 6_000, odometerKm: 10_500, receiptAttachmentIds: [await file()] });
    const issue = await post(car, "/issues", { title: "Ruido", odometerKm: 10_500, photoAttachmentIds: [await file()] });
    const plan = ok(await h.ana.send("GET", home.V(`/vehicles/${car}/service-plans`))).items[0];
    const record = await post(car, "/service-records", { title: "Pastillas", issueId: issue.id, servicePlanIds: [plan.id], amountCents: 9_000, invoiceAttachmentIds: [await file()] });
    const inspection = await post(car, "/inspections", { result: "FAVORABLE", nextDueDate: day(300), amountCents: 4_500, reportAttachmentIds: [await file()] });
    const policy = await post(car, "/insurance-policies", { insurerContactId: insurer, startDate: day(-10), endDate: day(300), amountCents: 30_000, documentAttachmentIds: [await file()] });
    const paidTax = await post(car, "/tax-payments", { year: YEAR, amountCents: 7_000, paidOn: today, receiptAttachmentIds: [await file()] });
    // Pagarlo ha dejado previsto el del año siguiente.
    const pendingTax = ok(await h.ana.send("GET", home.V(`/vehicles/${car}/tax-payments`))).items.find((tax: { paidOn: string | null }) => tax.paidOn === null);
    const fine = await post(car, "/fines", { offenseDate: day(-1), description: "Aparcar mal", fullAmountCents: 20_000, reducedAmountCents: 10_000, discountDeadline: day(20), documentAttachmentIds: [await file()] });
    const other = await post(car, "/other-costs", { description: "Peaje", amountCents: 1_200, receiptAttachmentIds: [await file()] });
    const subject = { moduleId: "vehicles", entityType: "vehicle", entityId: car };
    const document = ok(await h.ana.send("POST", H("/documents"), { title: "Permiso", kind: "vehicles.registrationCertificate", subject, expiresOn: day(100), attachmentIds: [await file()] }), 201);
    const children = [refuel, issue, plan, record, inspection, policy, paidTax, pendingTax, fine, other].map((row) => String(row.id));
    return { car, subject, document: String(document.id), ids: [car, ...children] };
  }

  const expenses = () => db().selectFrom("expenses_expense").select(["id", "amountCents", "originId"]).where("householdId", "=", home.id).orderBy("amountCents").execute();

  /** Saldo de cada miembro, en céntimos y siempre en el mismo orden. */
  const balances = async (): Promise<number[]> =>
    (ok(await h.ana.send("GET", H("/expenses/balances"))).members as Array<{ memberId: string; balanceCents: number }>).sort((a, b) => (a.memberId < b.memberId ? -1 : 1)).map((row) => row.balanceCents);

  /** Lo que queda en cada tabla que nombre el vehículo o algo suyo. */
  async function leftovers({ car, ids, document }: { car: string; ids: string[]; document: string }) {
    const left: Record<string, number> = {};
    const note = (table: string, rows: unknown[]) => rows.length > 0 && (left[table] = rows.length);
    for (const table of TABLES) {
      const rows = (await db().selectFrom(table).selectAll().where("householdId", "=", home.id).execute()) as Array<Record<string, unknown>>;
      note(table, rows.filter((row) => Object.values(row).some((value) => typeof value === "string" && ids.includes(value)) || row["vehicleId"] === car));
    }
    note("core_cost", await db().selectFrom("core_cost").select("id").where((eb) => eb.or([eb("subjectId", "in", ids), eb("sourceId", "in", ids)])).execute());
    note("core_reminder", await db().selectFrom("core_reminder").select("id").where("status", "=", "PENDING").where("refId", "in", [...ids, document]).execute());
    note("core_document", await db().selectFrom("core_document").select("id").where((eb) => eb.or([eb("subjectId", "in", ids), eb("id", "=", document)])).execute());
    note("core_attachment_link", await db().selectFrom("core_attachment_link").select("id").where("refId", "in", [...ids, document]).execute());
    return left;
  }

  it("RF-VEH-05 a: no queda nada suyo en ninguna tabla y no se toca lo de otro vehículo", async () => {
    const [gone, stays] = [await fullCar(), await fullCar("Ibiza")];
    const before = await leftovers(stays);
    // Que la prueba mira de verdad: el coche completo tiene algo en todas las tablas.
    expect(Object.keys(await leftovers(gone)).sort()).toEqual([...TABLES, "core_attachment_link", "core_cost", "core_document", "core_reminder"].sort());
    expect(await expenses()).toHaveLength(12);

    expect(ok(await remove(gone.car, { deleteExpenses: true }))).toEqual({ id: gone.car, deleted: true });
    expect(await leftovers(gone)).toEqual({});
    expect(await leftovers(stays)).toEqual(before);
    expect((await expenses()).every((row) => row.originId !== null && stays.ids.includes(row.originId))).toBe(true);
    expect(await expenses()).toHaveLength(6);
    expect((await h.ana.send("GET", home.V(`/vehicles/${gone.car}`))).status).toBe(404);
    expect((await h.activity(home, "vehicles.vehicle.deleted")).map((row) => row.summaryParams)).toEqual([{ name: "León" }]);
    // Los sucesos que quedaban por entregar no fallan ni resucitan nada.
    await h.deliver(home);
    expect(await leftovers(gone)).toEqual({});
    expect((await remove(gone.car)).status).toBe(404);
  });

  it("RF-VEH-05 a (gastos): con `deleteExpenses`, los liquidados se quedan, sin procedencia; los demás se borran y cambian los saldos", async () => {
    const car = await h.newVehicle(home);
    await post(car, "/other-costs", { description: "Antes de liquidar", amountCents: 1_000 });
    ok(await h.ana.send("POST", H("/expenses/settlements"), { fromMemberId: home.carlos, toMemberId: home.ana, amountCents: 100 }), 201);
    await post(car, "/other-costs", { description: "Después", amountCents: 2_000 });
    const before = await balances();
    ok(await remove(car, { deleteExpenses: true }));
    expect(await balances()).not.toEqual(before);
    expect(await expenses()).toEqual([{ id: expect.any(String), amountCents: 1_000, originId: null }]);
    expect(await db().selectFrom("core_cost").select("id").where("householdId", "=", home.id).execute()).toEqual([]);
  });

  it("RF-VEH-05 a (gastos): por defecto se quedan todos, sin procedencia, y los saldos no cambian", async () => {
    for (const body of [{}, { deleteExpenses: false }]) {
      home = await h.newHome();
      const car = await h.newVehicle(home);
      await post(car, "/other-costs", { description: "Peaje", amountCents: 1_000 });
      await post(car, "/other-costs", { description: "Alfombrillas", amountCents: 2_000 });
      const before = await balances();
      expect(before.some((cents) => cents !== 0)).toBe(true);
      ok(await remove(car, body));
      expect((await expenses()).map((row) => [row.amountCents, row.originId])).toEqual([[1_000, null], [2_000, null]]);
      expect(await balances()).toEqual(before);
      expect(await db().selectFrom("core_cost").select("id").where("householdId", "=", home.id).execute()).toEqual([]);
    }
  });

  it("RF-VEH-05 a, RF-NUC-174: un gasto imputado se queda en Gastos, sin imputar, y se puede imputar a otro", async () => {
    const [car, second] = [await h.newVehicle(home), await h.newVehicle(home, { name: "Ibiza" })];
    const expense = ok(await h.ana.send("POST", H("/expenses/expenses"), { description: "Funda", amountCents: 3_000, date: today }), 201);
    const allocate = (vehicle: string) => h.ana.send("POST", H("/costs/allocate"), { expenseId: expense.id, subject: { moduleId: "vehicles", entityType: "vehicle", entityId: vehicle }, expectedSubject: null });
    expect((await allocate(car)).status).toBeLessThan(300);
    ok(await remove(car));
    expect(await expenses()).toHaveLength(1);
    expect(await db().selectFrom("core_cost").select("id").where("householdId", "=", home.id).execute()).toEqual([]);
    expect((await allocate(second)).status).toBeLessThan(300);
  });

  it("RF-VEH-05 a (archivado): también se borra uno archivado, con sus documentos archivados", async () => {
    const full = await fullCar();
    ok(await h.ana.send("POST", home.V(`/vehicles/${full.car}/archive`), {}));
    ok(await remove(full.car));
    expect(await leftovers(full)).toEqual({});
  });

  it("RF-VEH-05 a (Gastos desactivado): se borra igual y no quedan costes", async () => {
    const full = await fullCar();
    ok(await h.ana.send("PUT", H("/modules/expenses"), { enabled: false }));
    ok(await remove(full.car));
    expect(await leftovers(full)).toEqual({});
    expect((await expenses()).every((row) => row.originId === null)).toBe(true);
  });

  it("RF-VEH-05 b: MEMBER y LIMITED reciben 403; ADMIN, sí; el nombre tiene que ser el suyo; y en otro hogar es 404", async () => {
    const car = await h.newVehicle(home);
    for (const user of [h.carlos, h.eva]) {
      expect((await remove(car, {}, user)).status).toBe(403);
      expect(ok(await user.send("GET", home.V(`/vehicles/${car}`))).canRemove).toBe(false);
    }
    expect(ok(await h.berta.send("GET", home.V(`/vehicles/${car}`))).canRemove).toBe(true);
    for (const confirmName of ["león", "Leon", "León 2"]) {
      const reply = await remove(car, { confirmName });
      expect([reply.status, reply.json.code]).toEqual([422, "CONFIRM_NAME_MISMATCH"]);
    }
    const other = await h.newHome();
    expect((await remove(car, {}, h.ana, other)).status).toBe(404);
    expect((await h.ana.send("GET", home.V(`/vehicles/${car}`))).status).toBe(200);
    ok(await remove(car, { confirmName: "  León " }, h.berta));
  });

  it("RF-VEH-05 (a la vez): dos borrados y varias altas y ediciones simultáneas acaban sin huérfanos ni bloqueos mutuos", async () => {
    const full = await fullCar();
    const linked = (await expenses()).map((row) => row.id);
    const replies = await Promise.all([
      remove(full.car, { deleteExpenses: true }),
      remove(full.car, { deleteExpenses: true }),
      ...linked.map((id, index) => h.ana.send("PATCH", H(`/expenses/expenses/${id}`), { amountCents: 5_000 + index })),
      ...Array.from({ length: 4 }, (_, index) => h.ana.send("POST", home.V(`/vehicles/${full.car}/other-costs`), { description: `Peaje ${index}`, amountCents: 100 })),
      h.eva.send("POST", home.V(`/vehicles/${full.car}/issues`), { title: "Ruido" }),
    ]);
    expect(replies.slice(0, 2).map((reply) => reply.status).sort()).toEqual([200, 404]);
    expect(replies.filter((reply) => reply.status >= 500).map((reply) => reply.text)).toEqual([]);
    expect(await leftovers(full)).toEqual({});
    expect(await db().selectFrom("core_cost").select("id").where("householdId", "=", home.id).execute()).toEqual([]);
    expect((await expenses()).filter((row) => row.originId !== null)).toEqual([]);
  });
});
