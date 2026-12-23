import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { startVehiclesHarness, type Home, type Reply, type User, type VehiclesHarness } from "./vehicles.harness";
import { withoutGenerated } from "@/core/testing/generated";

// Impuesto, multas y otros costes de Vehículos, de extremo a extremo y contra PostgreSQL REAL
// (docs/spec/05-vehiculos.md, RF-VEH-25, 27, 28, 29, 34 y 39).

const today = todayIn("Europe/Madrid", new Date());
const day = (days: number): PlainDate => addToPlainDate(today, { days });
const nextYear = (date: PlainDate) => addToPlainDate(date, { years: 1 });
const YEAR = Number(today.slice(0, 4));

describe.skipIf(!integrationDatabaseAvailable())("vehículos: impuesto, multas y otros costes (PostgreSQL)", () => {
  let h: VehiclesHarness;
  let home: Home;
  let car: string;

  beforeAll(async () => {
    h = await startVehiclesHarness("fogarr_veh_taxes");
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
  const fails = (reply: Reply, status: number, code?: string) => {
    expect(reply.status, reply.text).toBe(status);
    if (code !== undefined) expect(reply.json.code).toBe(code);
  };
  const url = (rest: string, vehicle = car) => home.V(`/vehicles/${vehicle}${rest}`);
  const addTax = async (body: Record<string, unknown> = {}, user: User = h.ana) => ok(await user.send("POST", url("/tax-payments"), { year: YEAR, amountCents: 6_820, dueDate: day(20), ...body }), 201);
  const payTax = (id: string, body: Record<string, unknown> = {}, user: User = h.ana) => user.send("POST", url(`/tax-payments/${id}/pay`), body);
  const taxes = async () => ok(await h.ana.send("GET", url("/tax-payments"))).items;
  const addFine = async (body: Record<string, unknown> = {}, user: User = h.ana) => ok(await user.send("POST", url("/fines"), { description: "Exceso de velocidad", fullAmountCents: 10_000, offenseDate: day(-10), ...body }), 201);
  const payFine = (id: string, body: Record<string, unknown> = {}, user: User = h.ana) => user.send("POST", url(`/fines/${id}/pay`), body);
  const expenses = () => integrationDb().selectFrom("expenses_expense").select(["id", "amountCents", "date", "description", "paidByMemberId"]).where("householdId", "=", home.id).orderBy("createdAt").execute();
  const costs = () => integrationDb().selectFrom("core_cost").select(["sourceType", "sourceId", "amountCents", "date", "description", "status"]).where("householdId", "=", home.id).orderBy("createdAt").execute();
  const states = async (type: string, id: string) => (await h.reminders(type, id)).map((row) => [row.dueDate, row.status, row.completedOn]);
  const editExpense = (id: string | undefined, body: Record<string, unknown>) => h.ana.send("PATCH", `/api/v1/households/${home.id}/expenses/expenses/${id}`, body);
  const receiptsOfExpense = async (id: string) => (await integrationDb().selectFrom("core_attachment_link").select("attachmentId").where("refModule", "=", "expenses").where("refId", "=", id).execute()).map((row) => row.attachmentId);

  // ------------------------------------------------------------------ Impuesto

  it("RF-VEH-25 a y RF-VEH-34: pendiente avisa el último día del periodo voluntario y no es un coste", async () => {
    const tax = await addTax({ municipality: "Vigo" });
    expect(tax).toMatchObject({ year: YEAR, amountCents: 6_820, isAmountEstimated: false, paidOn: null, municipality: "Vigo", cost: null, next: null, canUpdate: true, canDelete: true });
    expect(await h.reminders("taxPayment", tax.id)).toMatchObject([{ kind: "vehicles.tax", dedupeKey: `vehicles:tax:${tax.id}`, dueDate: day(20), status: "PENDING", titleKey: "vehicles.reminder.tax.ES" }]);
    expect(ok(await h.ana.send("GET", `/api/v1/households/${home.id}/reminders`)).items.map((item: { title: string }) => item.title)).toEqual([`IVTM ${YEAR} de León`]);
    expect([await costs(), await expenses()]).toEqual([[], []]);
    ok(await h.ana.send("PATCH", url(`/tax-payments/${tax.id}`), { dueDate: day(25) }));
    expect(await states("taxPayment", tax.id)).toEqual([[day(25), "PENDING", null]]);
    ok(await h.ana.send("DELETE", url(`/tax-payments/${tax.id}`)));
    expect(await states("taxPayment", tax.id)).toEqual([[day(25), "CANCELLED", null]]);
    fails(await h.ana.send("GET", url(`/tax-payments/${tax.id}`)), 404);
  });

  it("RF-VEH-25 b y RF-VEH-39: pagarlo crea su gasto con el justificante, cumple el aviso y deja pendiente el año siguiente", async () => {
    const tax = await addTax({ municipality: "Vigo" });
    const receipt = await h.ana.upload(home);
    const paid = ok(await payTax(tax.id, { paidOn: day(-2), amountCents: 7_000, receiptAttachmentIds: [receipt], cost: { paidByMemberId: home.berta } }));
    expect(paid).toMatchObject({ paidOn: day(-2), amountCents: 7_000, receiptAttachmentIds: [receipt], cost: { status: "LINKED", amountCents: 7_000, date: day(-2), description: `IVTM ${YEAR} · León` } });
    expect(paid.next).toMatchObject({ year: YEAR + 1, amountCents: 7_000, isAmountEstimated: true, dueDate: nextYear(day(20)), paidOn: null, municipality: "Vigo" });
    const [expense, ...others] = await expenses();
    expect(others).toEqual([]);
    expect(expense).toMatchObject({ amountCents: 7_000, date: day(-2), paidByMemberId: home.berta });
    expect(await receiptsOfExpense(expense?.id ?? "")).toEqual([receipt]);
    expect(await states("taxPayment", tax.id)).toEqual([[day(20), "DONE", day(-2)]]);
    expect(await states("taxPayment", paid.next.id)).toEqual([[nextYear(day(20)), "PENDING", null]]);
    expect(await h.activity(home, "vehicles.taxPayment.paid")).toHaveLength(1);
    // La estimación deja de serlo cuando alguien escribe el importe, aunque sea el mismo.
    expect(ok(await h.ana.send("PATCH", url(`/tax-payments/${paid.next.id}`), { notes: "Domiciliado" })).isAmountEstimated).toBe(true);
    expect(ok(await h.ana.send("PATCH", url(`/tax-payments/${paid.next.id}`), { amountCents: 7_000 })).isAmountEstimated).toBe(false);
  });

  it("RF-VEH-25 b: pagarlo dos veces, también a la vez, deja un pago, un gasto y un pendiente", async () => {
    const tax = await addTax();
    const replies = await Promise.all([payTax(tax.id), payTax(tax.id, { amountCents: 9_999 }), payTax(tax.id)]);
    for (const reply of replies) ok(reply);
    expect(replies.filter((reply) => reply.json.next !== null)).toHaveLength(1);
    const settled = { items: await taxes(), costs: await costs(), expenses: await expenses(), paid: await h.activity(home, "vehicles.taxPayment.paid") };
    expect(settled.items).toHaveLength(2);
    expect([settled.costs.length, settled.expenses.length, settled.paid.length]).toEqual([1, 1, 1]);
    ok(await payTax(tax.id, { amountCents: 1, paidOn: day(-5) }));
    expect({ items: await taxes(), costs: await costs(), expenses: await expenses(), paid: await h.activity(home, "vehicles.taxPayment.paid") }).toEqual(settled);
  });

  it("RF-VEH-25 b: con el año siguiente ya apuntado, exento, sin la sección o si ya pasó, no se crea otro pendiente", async () => {
    const old = await h.newVehicle(home, { name: "Viejo" });
    expect(ok(await h.ana.send("POST", url("/tax-payments", old), { year: YEAR - 3, amountCents: 5_000, paidOn: day(-900) }), 201).next).toBeNull();
    expect(ok(await h.ana.send("POST", url("/tax-payments", old), { year: YEAR - 1, amountCents: 5_000, paidOn: day(-300) }), 201).next).toMatchObject({ year: YEAR });
    const next = await addTax({ year: YEAR + 1, amountCents: 5_000, dueDate: day(400) });
    const tax = await addTax();
    expect(ok(await payTax(tax.id)).next).toBeNull();
    expect((await taxes()).map((item: { id: string; amountCents: number }) => [item.id, item.amountCents])).toEqual([[next.id, 5_000], [tax.id, 6_820]]);
    for (const change of [{ isTaxExempt: true }, { hasTax: false }]) {
      const other = await h.newVehicle(home, { name: "Otro" });
      const own = ok(await h.ana.send("POST", url("/tax-payments", other), { year: YEAR, amountCents: 100, dueDate: day(5) }), 201);
      ok(await h.ana.send("PATCH", home.V(`/vehicles/${other}`), change));
      expect(await states("taxPayment", own.id)).toEqual([[day(5), "CANCELLED", null]]);
      expect(ok(await h.ana.send("POST", url(`/tax-payments/${own.id}/pay`, other), {})).next).toBeNull();
      fails(await h.ana.send("POST", url("/tax-payments", other), { year: YEAR + 3 }), 409, "SECTION_DISABLED");
    }
  });

  it("RF-VEH-25 c: un año no se repite, ni a la vez, ni cambiando otro; en otro vehículo sí", async () => {
    const replies = await Promise.all([1, 2, 3].map(() => h.ana.send("POST", url("/tax-payments"), { year: YEAR })));
    expect(replies.map((reply) => reply.status).sort()).toEqual([201, 409, 409]);
    for (const reply of replies.filter(({ status }) => status === 409)) expect(reply.json.code).toBe("TAX_YEAR_EXISTS");
    const other = await addTax({ year: YEAR - 1, dueDate: null });
    fails(await h.ana.send("PATCH", url(`/tax-payments/${other.id}`), { year: YEAR }), 409, "TAX_YEAR_EXISTS");
    const second = await h.newVehicle(home, { name: "Otro" });
    ok(await h.ana.send("POST", url("/tax-payments", second), { year: YEAR }), 201);
  });

  it("RF-VEH-25 y RF-VEH-34 (volver a pendiente): borra el coste y su gasto y el aviso revive con su fecha; se puede pagar otra vez", async () => {
    const tax = await addTax();
    ok(await payTax(tax.id));
    const back = ok(await h.ana.send("PATCH", url(`/tax-payments/${tax.id}`), { paidOn: null }));
    expect(back).toMatchObject({ paidOn: null, amountCents: 6_820, cost: null });
    expect([await costs(), await expenses()]).toEqual([[], []]);
    expect((await h.reminders("taxPayment", tax.id)).filter((row) => row.status === "PENDING").map((row) => row.dueDate)).toEqual([day(20)]);
    expect(ok(await payTax(tax.id)).next).toBeNull();
    expect((await h.reminders("taxPayment", tax.id)).filter((row) => row.status === "PENDING")).toEqual([]);
    expect([(await costs()).length, (await expenses()).length, (await taxes()).length]).toEqual([1, 1, 2]);
  });

  it("RF-VEH-25 (datos): nace pagado como al pagarlo; sin importe, con fecha futura o fechando uno pendiente, 422", async () => {
    const born = await addTax({ paidOn: day(-30), dueDate: day(-20) });
    expect(born).toMatchObject({ paidOn: day(-30), cost: { status: "LINKED" }, next: { year: YEAR + 1, dueDate: nextYear(day(-20)) } });
    expect(await h.reminders("taxPayment", born.id)).toEqual([]);
    const blank = await addTax({ year: YEAR - 3, amountCents: null, dueDate: null });
    fails(await payTax(blank.id), 422);
    fails(await payTax(blank.id, { amountCents: 100, paidOn: day(3) }), 422);
    fails(await h.ana.send("PATCH", url(`/tax-payments/${blank.id}`), { paidOn: today }), 422);
    fails(await h.ana.send("POST", url("/tax-payments"), { year: YEAR - 4, paidOn: today }), 422);
    fails(await h.ana.send("PATCH", url(`/tax-payments/${born.id}`), { amountCents: null }), 422);
    expect(await costs()).toHaveLength(1);
    // Corregir uno pagado cambia su gasto.
    ok(await h.ana.send("PATCH", url(`/tax-payments/${born.id}`), { amountCents: 6_000, paidOn: day(-31) }));
    expect(await expenses()).toMatchObject([{ amountCents: 6_000, date: day(-31) }]);
  });

  it("RF-VEH-35: marcar el aviso desde el núcleo no da por pagado nada: pide los datos, y pagarlo después no repite el aviso", async () => {
    const tax = await addTax();
    const [reminder] = await h.reminders("taxPayment", tax.id);
    ok(await h.ana.send("POST", `/api/v1/households/${home.id}/reminders/${reminder?.id}/complete`, {}));
    await h.deliver(home);
    expect(await h.notices(home, "vehicles.reminder.needsDetails")).toMatchObject([{ recipientMemberId: home.ana, titleKey: "vehicles.notification.needsDetails.tax.title" }]);
    expect(await costs()).toEqual([]);
    ok(await payTax(tax.id));
    await h.deliver(home);
    expect(await h.notices(home, "vehicles.reminder.needsDetails")).toHaveLength(1);
  });

  // ------------------------------------------------------------------ Multas

  it("RF-VEH-27 b: el pronto pago avisa a quien conducía; sin conductor, a los del vehículo o a todos", async () => {
    ok(await h.ana.send("PUT", url("/drivers"), { drivers: [{ memberId: home.berta }] }));
    const fine = await addFine({ notifiedOn: day(-3), reducedAmountCents: 5_000, reducedUntilDate: day(17), driverMemberId: home.carlos });
    expect(fine).toMatchObject({ status: "PENDING", amountCents: null, paidOn: null, cost: null, driverMemberId: home.carlos });
    expect(await h.reminders("fine", fine.id)).toMatchObject([{ kind: "vehicles.fine", dueDate: day(17), status: "PENDING", assignees: [home.carlos] }]);
    ok(await h.ana.send("PATCH", url(`/fines/${fine.id}`), { driverMemberId: null }));
    expect(await h.reminders("fine", fine.id)).toMatchObject([{ assignees: [home.berta] }]);
    ok(await h.ana.send("PUT", url("/drivers"), { drivers: [] }));
    expect(await h.reminders("fine", fine.id)).toMatchObject([{ assignees: [] }]);
    // Sin fecha límite no hay de qué avisar.
    expect(await h.reminders("fine", (await addFine()).id)).toEqual([]);
  });

  it("RF-VEH-27 c y RF-VEH-28 b: pagarla en plazo propone el importe reducido, cumple el aviso y deja el coste sin gasto", async () => {
    const fine = await addFine({ reducedAmountCents: 5_000, reducedUntilDate: day(10) });
    const paid = ok(await payFine(fine.id));
    expect(paid).toMatchObject({ status: "PAID", amountCents: 5_000, paidOn: today, cost: { status: "UNLINKED", amountCents: 5_000, date: today, description: "Multa · León" } });
    expect(await expenses()).toEqual([]);
    expect(await states("fine", fine.id)).toEqual([[day(10), "DONE", today]]);
    const late = await addFine({ reducedAmountCents: 5_000, reducedUntilDate: day(-5) });
    expect(await states("fine", late.id)).toEqual([]);
    expect(ok(await payFine(late.id)).amountCents).toBe(10_000);
    expect(ok(await h.ana.send("GET", url("/costs"))).categories).toEqual([{ category: "FINE", totalCents: 15_000, count: 2 }]);
  });

  it("RF-VEH-28 a: con la casilla, o si lo dicen los ajustes, pasa a Gastos; la notificación no va con el gasto", async () => {
    const notice = await h.ana.upload(home);
    const fine = await addFine({ documentAttachmentIds: [notice] });
    expect(ok(await payFine(fine.id, { amountCents: 4_321, cost: { createExpense: true, paidByMemberId: home.carlos } })).cost.status).toBe("LINKED");
    const [expense] = await expenses();
    expect(expense).toMatchObject({ amountCents: 4_321, paidByMemberId: home.carlos, description: "Multa · León" });
    expect(await receiptsOfExpense(expense?.id ?? "")).toEqual([]);
    ok(await h.ana.send("PUT", home.V("/settings"), { createExpenseByDefault: { fine: true } }));
    expect(ok(await payFine((await addFine()).id)).cost.status).toBe("LINKED");
    expect(ok(await payFine((await addFine()).id, { cost: { createExpense: false } })).cost.status).toBe("UNLINKED");
    expect(await expenses()).toHaveLength(2);
  });

  it("RF-VEH-27: pagarla dos veces a la vez deja un coste y un cambio de estado", async () => {
    const fine = await addFine({ reducedUntilDate: day(5) });
    for (const reply of await Promise.all([1, 2, 3].map((cents) => payFine(fine.id, { amountCents: cents * 100, cost: { createExpense: true } })))) expect(ok(reply).status).toBe("PAID");
    expect([(await costs()).length, (await expenses()).length, (await h.activity(home, "vehicles.fine.statusChanged")).length]).toEqual([1, 1, 1]);
  });

  it("RF-VEH-27 y RF-VEH-34 (cambiar de estado): recurrirla cancela el aviso; devolver una pagada a pendiente borra el coste y revive el aviso", async () => {
    const fine = await addFine({ reducedUntilDate: day(12) });
    const set = async (body: Record<string, unknown>) => ok(await h.ana.send("PATCH", url(`/fines/${fine.id}`), body));
    const pending = async () => (await h.reminders("fine", fine.id)).filter((row) => row.status === "PENDING").map((row) => row.dueDate);
    await set({ status: "APPEALED" });
    expect(await pending()).toEqual([]);
    await set({ status: "PENDING" });
    expect(await pending()).toEqual([day(12)]);
    ok(await payFine(fine.id, { cost: { createExpense: true } }));
    expect(await pending()).toEqual([]);
    expect(await set({ status: "PENDING" })).toMatchObject({ status: "PENDING", paidOn: null, amountCents: null, cost: null });
    expect([await costs(), await expenses(), await pending()]).toEqual([[], [], [day(12)]]);
    // De pagada a recurrida y de ahí a pendiente: el aviso, que se cerró al pagar, también vuelve.
    ok(await payFine(fine.id));
    await set({ status: "APPEALED" });
    expect(await pending()).toEqual([]);
    await set({ status: "PENDING" });
    expect(await pending()).toEqual([day(12)]);
  });

  it("RF-VEH-27 (datos): fechas e importes que no encajan, pagar por la puerta de atrás y un conductor de fuera, 422", async () => {
    const fine = await addFine({ notifiedOn: day(-3) });
    for (const body of [
      { notifiedOn: day(-11) },
      { reducedUntilDate: day(-4) },
      { reducedAmountCents: 10_001 },
      { offenseDate: day(5) },
      { paidOn: today },
      { amountCents: 100 },
      { driverMemberId: createId() },
      { driverMemberId: (await h.newHome()).ana },
    ]) fails(await h.ana.send("PATCH", url(`/fines/${fine.id}`), body), 422);
    fails(await h.ana.send("PATCH", url(`/fines/${fine.id}`), { status: "PAID" }), 400);
    fails(await payFine(fine.id, { paidOn: day(-11) }), 422);
    fails(await payFine(fine.id, { paidOn: day(4) }), 422);
    expect(ok(await h.ana.send("GET", url(`/fines/${fine.id}`)))).toMatchObject({ status: "PENDING", updatedAt: fine.updatedAt });
    ok(await payFine(fine.id, { cost: { createExpense: true } }));
    ok(await h.ana.send("PATCH", url(`/fines/${fine.id}`), { amountCents: 9_000, paidOn: day(-1) }));
    expect(await expenses()).toMatchObject([{ amountCents: 9_000, date: day(-1) }]);
  });

  // ------------------------------------------------------------------ Otros costes

  it("RF-VEH-29: crea su gasto con el justificante, los kilómetros no son una lectura y se corrige y se borra con él", async () => {
    const receipt = await h.ana.upload(home);
    const saved = ok(await h.ana.send("POST", url("/other-costs"), { kind: "TOLL", description: "Peaje AP-9", amountCents: 1_230, costDate: day(-4), odometerKm: 50_000, receiptAttachmentIds: [receipt] }), 201);
    expect(saved).toMatchObject({ kind: "TOLL", odometerKm: 50_000, cost: { status: "LINKED", description: "Peaje AP-9 · León", date: day(-4) } });
    expect(ok(await h.ana.send("GET", home.V(`/vehicles/${car}`))).currentOdometerKm).toBeNull();
    const [expense] = await expenses();
    expect(await receiptsOfExpense(expense?.id ?? "")).toEqual([receipt]);
    ok(await h.ana.send("PATCH", url(`/other-costs/${saved.id}`), { description: "Peaje", amountCents: 1_500, costDate: day(-5) }));
    expect(await costs()).toMatchObject([{ amountCents: 1_500, date: day(-5), description: "Peaje · León" }]);
    expect(await expenses()).toMatchObject([{ amountCents: 1_500, date: day(-5), description: "Peaje · León" }]);
    expect(ok(await h.ana.send("GET", url("/costs"))).entries).toMatchObject([{ entityType: "otherCost", category: "OTHER", title: "Peaje", amountCents: 1_500, path: `/vehicles/${car}/other-costs/${saved.id}` }]);
    ok(await h.ana.send("DELETE", url(`/other-costs/${saved.id}`)));
    expect([await costs(), await expenses()]).toEqual([[], []]);
    fails(await h.ana.send("POST", url("/other-costs"), { description: "Futuro", amountCents: 1, costDate: day(3) }), 422);
    // Una descripción al límite cabe en el coste, recortada.
    const long = ok(await h.ana.send("POST", url("/other-costs"), { description: "ñ".repeat(200), amountCents: 100 }), 201);
    expect(long.description).toHaveLength(200);
    expect(long.cost.description).toHaveLength(200);
    expect(long.cost.description.endsWith("ñ · León")).toBe(true);
  });

  // ------------------------------------------------------------------ Lo común

  it("RF-VEH-39 d y e: cambiar el importe en Gastos lo copia al registro; borrar allí el gasto conserva el registro", async () => {
    const tax = await addTax({ paidOn: day(-1) });
    const fine = await addFine();
    ok(await payFine(fine.id, { cost: { createExpense: true } }));
    const other = ok(await h.ana.send("POST", url("/other-costs"), { description: "Lavado", amountCents: 900 }), 201);
    const read = async () => [ok(await h.ana.send("GET", url(`/tax-payments/${tax.id}`))), ok(await h.ana.send("GET", url(`/fines/${fine.id}`))), ok(await h.ana.send("GET", url(`/other-costs/${other.id}`)))];
    for (const [index, [type, id]] of ([["taxPayment", tax.id], ["fine", fine.id], ["otherCost", other.id]] as const).entries()) {
      ok(await editExpense((await h.costOf(type, id))?.providerRefId ?? undefined, { amountCents: 2_000 + index }));
    }
    await h.deliver(home);
    expect((await read()).map((row) => [row.amountCents, row.cost.amountCents, row.cost.status])).toEqual([[2_000, 2_000, "LINKED"], [2_001, 2_001, "LINKED"], [2_002, 2_002, "LINKED"]]);
    // Un aviso que llega tarde, con el impuesto ya de vuelta a pendiente, no le toca el importe.
    ok(await editExpense((await h.costOf("taxPayment", tax.id))?.providerRefId ?? undefined, { amountCents: 3_000 }));
    ok(await h.ana.send("PATCH", url(`/tax-payments/${tax.id}`), { paidOn: null }));
    await h.deliver(home);
    expect((await read())[0]).toMatchObject({ amountCents: 2_000, cost: null });
    ok(await h.ana.send("DELETE", `/api/v1/households/${home.id}/expenses/expenses/${(await h.costOf("fine", fine.id))?.providerRefId}`));
    expect((await read())[1]).toMatchObject({ amountCents: 2_001, status: "PAID", cost: { status: "DETACHED" } });
  });

  it("RF-VEH-25, RF-VEH-27 y RF-VEH-29 (permisos): LIMITED solo mira; un MEMBER borra lo suyo y un ADMIN, lo de cualquiera", async () => {
    const [tax, fine] = [await addTax(), await addFine()];
    const other = ok(await h.ana.send("POST", url("/other-costs"), { description: "Lavado", amountCents: 900 }), 201);
    const records = [`/tax-payments/${tax.id}`, `/fines/${fine.id}`, `/other-costs/${other.id}`];
    for (const path of ["/tax-payments", "/fines", "/other-costs", ...records]) ok(await h.eva.send("GET", url(path)));
    expect(ok(await h.eva.send("GET", url(records[1] as string)))).toMatchObject({ canUpdate: false, canDelete: false });
    fails(await h.eva.send("POST", url("/tax-payments"), { year: YEAR + 5 }), 403);
    fails(await h.eva.send("POST", url("/fines"), { description: "X", fullAmountCents: 1 }), 403);
    fails(await h.eva.send("POST", url("/other-costs"), { description: "X", amountCents: 1 }), 403);
    fails(await payTax(tax.id, {}, h.eva), 403);
    fails(await payFine(fine.id, {}, h.eva), 403);
    for (const path of records) {
      fails(await h.eva.send("PATCH", url(path), {}), 403);
      fails(await h.eva.send("DELETE", url(path)), 403);
      ok(await h.carlos.send("PATCH", url(path), {}));
      fails(await h.carlos.send("DELETE", url(path)), 403);
      ok(await h.berta.send("DELETE", url(path)));
    }
    const own = await addFine({}, h.carlos);
    expect(own.canDelete).toBe(true);
    ok(await h.carlos.send("DELETE", url(`/fines/${own.id}`)));
  });

  it("RNF-NUC-01, RF-VEH-04 b: desde otro hogar u otro vehículo, 404; en uno archivado se lee y no se escribe", async () => {
    const [tax, fine] = [await addTax(), await addFine()];
    const other = ok(await h.ana.send("POST", url("/other-costs"), { description: "Lavado", amountCents: 900 }), 201);
    const records = [`/tax-payments/${tax.id}`, `/fines/${fine.id}`, `/other-costs/${other.id}`];
    const foreign = await h.newHome();
    const [foreignCar, sibling] = [await h.newVehicle(foreign), await h.newVehicle(home, { name: "Otro" })];
    for (const path of records) {
      for (const at of [foreign.V(`/vehicles/${foreignCar}${path}`), foreign.V(`/vehicles/${car}${path}`), url(path, sibling)]) {
        for (const method of ["GET", "PATCH", "DELETE"]) fails(await h.ana.send(method, at), 404);
        if (!path.startsWith("/other")) fails(await h.ana.send("POST", `${at}/pay`, {}), 404);
      }
    }
    for (const list of ["/tax-payments", "/fines", "/other-costs"]) fails(await h.ana.send("GET", foreign.V(`/vehicles/${car}${list}`)), 404);
    ok(await h.ana.send("POST", url("/archive"), {}));
    for (const path of records) {
      expect(ok(await h.ana.send("GET", url(path)))).toMatchObject({ canUpdate: false, canDelete: false });
      fails(await h.ana.send("PATCH", url(path), {}), 409, "VEHICLE_ARCHIVED");
      fails(await h.ana.send("DELETE", url(path)), 409, "VEHICLE_ARCHIVED");
    }
    fails(await payTax(tax.id), 409, "VEHICLE_ARCHIVED");
    fails(await payFine(fine.id), 409, "VEHICLE_ARCHIVED");
  });

  it("RNF-VEH-11: ni la actividad, ni los avisos, ni el gasto de una multa llevan su descripción, su expediente ni importes", async () => {
    const fine = await addFine({ description: "Alcoholemia", referenceNumber: "EXP-777", authority: "DGT", reducedUntilDate: day(8) });
    ok(await payFine(fine.id, { amountCents: 98_765, cost: { createExpense: true } }));
    const db = integrationDb();
    const written = withoutGenerated(JSON.stringify([
      await db.selectFrom("core_activity").selectAll().where("householdId", "=", home.id).where("event", "like", "vehicles.%").execute(),
      await h.reminders("fine", fine.id),
      await db.selectFrom("core_notification").selectAll().where("householdId", "=", home.id).execute(),
    ]));
    for (const secret of ["Alcoholemia", "EXP-777", "DGT", "98765"]) expect(written).not.toContain(secret);
    expect((await expenses())[0]?.description).toBe("Multa · León");
  });
});
