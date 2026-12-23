import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { lockPolicy, syncPoliciesOf } from "@/modules/pets/server/insurance-reminders";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";
import { withoutGenerated } from "@/core/testing/generated";

// Seguros, servicios y resumen de gasto contra PostgreSQL REAL (docs/spec/04-mascotas.md, apartados 3.7 y
// 3.10). Cada prueba trabaja en un hogar nuevo.

describe.skipIf(!integrationDatabaseAvailable())("mascotas: seguros y servicios (PostgreSQL)", () => {
  let h: PetsHarness;
  beforeAll(async () => {
    h = await startPetsHarness("fogarr_pets_insurance");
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
      api: (rest: string) => `/api/v1/households/${home.id}${rest}`,
      policy: (body: object = {}, user = h.ana) => ok(user, "POST", home.P("/insurance-policies"), { insurerName: "Aseguradora A", type: "HEALTH", petIds: [petId], renewalDate: day(100), ...body }),
      get: (id: string) => ok(h.ana, "GET", home.P(`/insurance-policies/${id}`)),
      patch: (id: string, body: object) => ok(h.ana, "PATCH", home.P(`/insurance-policies/${id}`), body),
      service: (body: object = {}, user = h.ana) => ok(user, "POST", home.P("/service-records"), { petId, kind: "GROOMING", title: "Servicio A", ...body }),
      upcoming: async (query = "", user = h.ana) => (await ok(user, "GET", home.P(`/upcoming${query}`))).items,
    };
  }
  const pending = async (id: string) => (await h.reminders("insurancePolicy", id)).filter((reminder) => reminder.status === "PENDING");
  const setStatus = (home: Home, petId: string, status: string) => ok(h.ana, "PUT", home.P(`/pets/${petId}/status`), { status });
  const expenseOf = async (serviceId: string) => {
    const cost = await h.costOf("serviceRecord", serviceId);
    return integrationDb().selectFrom("expenses_expense").select(["id", "amountCents", "date", "description"]).where("id", "=", cost?.providerRefId ?? "").executeTakeFirst();
  };
  /** Lo que hace el repaso diario con las pólizas de una mascota. */
  const sweep = (home: Home, policyId: string, petId: string) =>
    h.source(home).db.transaction(async (tx) => {
      await lockPolicy(tx, policyId);
      await syncPoliciesOf({ ...h.source(home), db: tx }, petId);
    });

  // -------------------------------------------------------------------------------------
  // Pólizas

  it("RF-MAS-70: una póliza guarda sus datos, cubre a varias mascotas del hogar y admite ficheros", async () => {
    const { home, petId, policy, get, patch } = await setup();
    const second = await h.newPet(home, { name: "Sol" });
    const insurerContactId = await h.newContact(home, "Mutua A", ["insurer"]);
    const file = await h.ana.upload(home);
    const body = { insurerContactId, policyNumber: "A-1", type: "COMBINED", startDate: day(-10), premiumCents: 20_000, paymentFrequency: "ANNUAL", coverageLimitCents: 300_000, deductibleCents: 5_000, claimsPhone: "600000000", notes: "Nota" };
    const created = await policy({ ...body, petIds: [second, petId, petId], documentAttachmentIds: [file] });
    expect(created).toMatchObject({ ...body, insurerContact: { name: "Mutua A" }, autoRenews: true, status: "ACTIVE", documentAttachmentIds: [file], canUpdate: true });
    expect(created.pets).toEqual([{ id: petId, name: "Nube" }, { id: second, name: "Sol" }]);
    expect((await patch(created.id, { petIds: [second], documentAttachmentIds: [] }))).toMatchObject({ pets: [{ id: second }], documentAttachmentIds: [] });
    expect((await ok(h.ana, "GET", home.P(`/insurance-policies?petId=${petId}`))).items).toEqual([]);
    expect((await ok(h.ana, "GET", home.P(`/insurance-policies?petId=${second}&status=ACTIVE`))).items).toHaveLength(1);
    expect((await get(created.id)).policyNumber).toBe("A-1");

    const activity = await h.activity(home, "pets.insurancePolicy.created");
    expect(activity).toHaveLength(1);
    expect(withoutGenerated(JSON.stringify([activity, await h.activity(home, "pets.insurancePolicy.updated")]))).not.toMatch(/Aseguradora A|A-1|600000000|20000/);
  });

  it("RF-MAS-70: las mascotas, el contacto y las fechas se validan, y una de otro hogar no existe", async () => {
    const { home, petId, policy, patch } = await setup();
    const other = await setup();
    const url = home.P("/insurance-policies");
    const base = { insurerName: "Aseguradora A", type: "HEALTH", petIds: [petId] };
    await fails(h.ana, "POST", url, { ...base, petIds: [] }, 400);
    await fails(h.ana, "POST", url, { ...base, petIds: [petId, other.petId] }, 404);
    await fails(h.ana, "POST", url, { ...base, petIds: [petId, createId()] }, 404);
    await fails(h.ana, "POST", url, { ...base, insurerContactId: await h.newContact(other.home, "Otra", ["insurer"]) }, 404);
    await fails(h.ana, "POST", url, { ...base, startDate: today, renewalDate: day(-1) }, 422);
    const row = await policy({ startDate: today });
    const one = home.P(`/insurance-policies/${row.id}`);
    await fails(h.ana, "PATCH", one, { petIds: [] }, 400);
    await fails(h.ana, "PATCH", one, { petIds: [petId, other.petId] }, 404);
    await fails(h.ana, "PATCH", one, { renewalDate: day(-1) }, 422);
    for (const [method, rest] of [["GET", ""], ["PATCH", ""], ["DELETE", ""], ["POST", "/renew"]]) await fails(h.ana, method as string, other.home.P(`/insurance-policies/${row.id}${rest}`), {}, 404);

    const gone = await h.newPet(home, { name: "Sol" });
    await setStatus(home, gone, "DECEASED");
    await fails(h.ana, "POST", url, { ...base, petIds: [gone] }, 409, "PET_NOT_ACTIVE");
    await fails(h.ana, "PATCH", one, { petIds: [petId, gone] }, 422);
    expect((await patch(row.id, {})).pets).toHaveLength(1);
  });

  it("RF-MAS-70 (permisos): LIMITED no ve los seguros en ningún sitio y sin ver costes no salen los importes", async () => {
    const { home, petId, policy, api, upcoming } = await setup();
    const row = await policy({ renewalDate: day(5), premiumCents: 20_000 });
    for (const [method, rest] of [["GET", ""], ["GET", `/${row.id}`], ["PATCH", `/${row.id}`], ["DELETE", `/${row.id}`], ["POST", `/${row.id}/renew`]]) await fails(h.eva, method as string, home.P(`/insurance-policies${rest}`), {}, 403);
    await fails(h.eva, "POST", home.P("/insurance-policies"), { insurerName: "B", type: "HEALTH", petIds: [petId] }, 403);
    expect(await upcoming("", h.eva)).toEqual([]);
    expect(await upcoming()).toMatchObject([{ kind: "INSURANCE", petId, dueDate: day(5) }]);
    const agenda = `${api("/calendar")}?from=${today}&to=${day(10)}`;
    expect(JSON.stringify(await ok(h.eva, "GET", agenda))).not.toContain("Aseguradora A");
    expect(JSON.stringify(await ok(h.ana, "GET", agenda))).toContain("Aseguradora A");
    expect((await ok(h.eva, "GET", home.P(`/pets/${petId}/care-sheet`))).insurance).toEqual([]);
    expect((await ok(h.carlos, "GET", home.P(`/insurance-policies/${row.id}`))).premiumCents).toBe(20_000);
    expect(JSON.stringify(await h.outbox(home))).not.toContain("Aseguradora A");
  });

  it("RF-MAS-71: avisa 30 y 7 días antes una sola vez, sigue a la fecha y se retira al cancelar o si ninguna mascota sigue en casa", async () => {
    const { home, petId, policy, patch } = await setup();
    const second = await h.newPet(home, { name: "Sol" });
    const row = await policy({ petIds: [petId, second] });
    expect(await h.reminders("insurancePolicy", row.id)).toMatchObject([{ kind: "pets.insurance.renewal", status: "PENDING", dueDate: day(100), leadTimes: [43_200, 10_080] }]);
    await patch(row.id, { notes: "Otra" });
    await sweep(home, row.id, petId);
    expect(await h.reminders("insurancePolicy", row.id)).toHaveLength(1);
    await patch(row.id, { renewalDate: day(120) });
    expect(await pending(row.id)).toMatchObject([{ dueDate: day(120) }]);
    await patch(row.id, { status: "CANCELLED" });
    expect(await pending(row.id)).toEqual([]);
    await patch(row.id, { status: "ACTIVE" });
    expect(await pending(row.id)).toHaveLength(1);
    await setStatus(home, petId, "DECEASED");
    expect(await pending(row.id)).toHaveLength(1);
    await setStatus(home, second, "REHOMED");
    expect(await pending(row.id)).toEqual([]);
    await setStatus(home, second, "ACTIVE");
    expect(await pending(row.id)).toMatchObject([{ dueDate: day(120) }]);
    await ok(h.ana, "DELETE", home.P(`/insurance-policies/${row.id}`));
    expect(await pending(row.id)).toEqual([]);
  });

  it("RF-MAS-71: completar el aviso desde el núcleo avanza un año una sola vez, aunque el evento se repita; omitirlo, no", async () => {
    const { home, petId, policy, get, api } = await setup();
    const row = await policy();
    await ok(h.ana, "POST", api(`/reminders/${(await pending(row.id))[0]?.id}/complete`));
    const events = await h.outbox(home);
    const next = addToPlainDate(day(100), { years: 1 });
    for (const event of [...events, ...events]) await h.deliverRow(home, event);
    await sweep(home, row.id, petId);
    expect((await get(row.id)).renewalDate).toBe(next);
    expect(await pending(row.id)).toMatchObject([{ dueDate: next }]);

    // Quien se adelanta a la entrega la renueva: el evento atrasado no la mueve otra vez.
    const raced = await policy({ insurerName: "Aseguradora B" });
    await ok(h.ana, "POST", api(`/reminders/${(await pending(raced.id))[0]?.id}/complete`));
    await ok(h.ana, "POST", home.P(`/insurance-policies/${raced.id}/renew`), {});
    await h.deliver(home);
    expect((await get(raced.id)).renewalDate).toBe(next);

    const skipped = await policy({ insurerName: "Aseguradora C" });
    await ok(h.ana, "POST", api(`/reminders/${(await pending(skipped.id))[0]?.id}/skip`));
    const manual = await policy({ insurerName: "Aseguradora D", autoRenews: false });
    await ok(h.ana, "POST", api(`/reminders/${(await pending(manual.id))[0]?.id}/complete`));
    await h.deliver(home);
    for (const id of [skipped.id, manual.id]) expect(await get(id)).toMatchObject({ renewalDate: day(100), status: "ACTIVE" });
  });

  it("RF-MAS-71: «Renovada» avanza un año o a la fecha enviada, y repetirlo con fecha no hace nada", async () => {
    const { home, policy, patch } = await setup();
    const row = await policy();
    const renew = home.P(`/insurance-policies/${row.id}/renew`);
    const next = addToPlainDate(day(100), { years: 1 });
    expect(await ok(h.ana, "POST", renew, {})).toMatchObject({ renewalDate: next, status: "ACTIVE" });
    expect(await pending(row.id)).toMatchObject([{ dueDate: next }]);
    await Promise.all([1, 2].map(() => ok(h.ana, "POST", renew, { renewalDate: day(800) })));
    expect(await pending(row.id)).toMatchObject([{ dueDate: day(800) }]);
    await fails(h.ana, "POST", renew, { renewalDate: day(700) }, 422);
    await patch(row.id, { status: "CANCELLED" });
    await fails(h.ana, "POST", renew, {}, 422);
    const undated = await policy({ renewalDate: null });
    expect(await pending(undated.id)).toEqual([]);
    await fails(h.ana, "POST", home.P(`/insurance-policies/${undated.id}/renew`), {}, 422);
  });

  it("RF-MAS-71: el repaso da por vencida la que no se renueva sola y ya ha pasado, y renovarla la recupera", async () => {
    const { home, petId, policy, get } = await setup();
    const manual = await policy({ autoRenews: false, renewalDate: day(3) });
    const auto = await policy({ insurerName: "Aseguradora B", renewalDate: day(3) });
    await integrationDb().updateTable("pets_insurance_policy").set({ renewalDate: day(-1) }).where("id", "in", [manual.id, auto.id]).execute();
    await sweep(home, manual.id, petId);
    expect(await get(manual.id)).toMatchObject({ status: "EXPIRED", renewalDate: day(-1) });
    expect(await pending(manual.id)).toEqual([]);
    // La que se renueva sola espera a que alguien lo confirme.
    expect(await get(auto.id)).toMatchObject({ status: "ACTIVE", renewalDate: day(-1) });
    expect(await ok(h.ana, "POST", home.P(`/insurance-policies/${manual.id}/renew`), {})).toMatchObject({ status: "ACTIVE" });
    expect(await pending(manual.id)).toHaveLength(1);
  });

  // -------------------------------------------------------------------------------------
  // Servicios y costes

  it("RF-MAS-112: un servicio crea su gasto con el ticket, sigue a sus cambios y al borrarlo pregunta por el gasto", async () => {
    const { home, petId, service } = await setup();
    const receipt = await h.berta.upload(home);
    const created = await service({ kind: "BOARDING", startDate: day(-3), endDate: day(-1), notes: "Nota", receiptAttachmentIds: [receipt], cost: { amountCents: 4_500 } }, h.berta);
    expect(created).toMatchObject({ petId, petName: "Nube", policyId: null, startDate: day(-3), endDate: day(-1), receiptAttachmentIds: [receipt], cost: { amountCents: 4_500 } });
    expect(await h.costOf("serviceRecord", created.id)).toMatchObject({ subjectType: "pet", subjectId: petId, date: day(-3), status: "LINKED" });
    expect(await expenseOf(created.id)).toMatchObject({ amountCents: 4_500, date: day(-3), description: "Residencia · Nube" });
    const url = home.P(`/service-records/${created.id}`);
    expect(await ok(h.ana, "PATCH", url, { startDate: day(-2), cost: { amountCents: 5_000 } })).toMatchObject({ cost: { amountCents: 5_000 } });
    expect(await expenseOf(created.id)).toMatchObject({ amountCents: 5_000, date: day(-2) });
    expect((await ok(h.ana, "GET", home.P(`/service-records?petId=${petId}`))).items).toMatchObject([{ id: created.id }]);
    const expense = await expenseOf(created.id);
    await ok(h.ana, "DELETE", `${url}?deleteExpense=true`);
    expect(await h.costOf("serviceRecord", created.id)).toBeUndefined();
    expect(await integrationDb().selectFrom("expenses_expense").select("id").where("id", "=", expense?.id ?? "").executeTakeFirst()).toBeUndefined();
  });

  it("RF-MAS-112: un servicio es de una mascota de casa, no se paga en el futuro y solo lo escribe quien puede", async () => {
    const { home, petId, service } = await setup();
    const other = await setup();
    const url = home.P("/service-records");
    const base = { kind: "GROOMING", title: "Servicio A" };
    await fails(h.ana, "POST", url, base, 422);
    await fails(h.ana, "POST", url, { ...base, petId: other.petId }, 404);
    for (const kind of ["FEE", "ACCESSORY", "INSURANCE_PREMIUM"]) await fails(h.ana, "POST", url, { ...base, kind, petId, startDate: day(2) }, 422);
    await fails(h.ana, "POST", url, { ...base, petId, startDate: day(2), cost: { amountCents: 100, date: day(2) } }, 422);
    await fails(h.ana, "POST", url, { ...base, petId, startDate: today, endDate: day(-1) }, 422);
    await fails(h.eva, "POST", url, { ...base, petId }, 403);
    await fails(h.eva, "GET", url, {}, 403);
    const row = await service();
    for (const method of ["GET", "PATCH", "DELETE"]) await fails(h.ana, method, other.home.P(`/service-records/${row.id}`), {}, 404);
    await setStatus(home, petId, "DECEASED");
    await fails(h.ana, "POST", url, { ...base, petId }, 409, "PET_NOT_ACTIVE");
  });

  it("RF-MAS-112 (agenda): la residencia sale cada día de la estancia, sin importe y solo a quien ve los costes", async () => {
    const { service, api } = await setup();
    await service({ kind: "BOARDING", startDate: day(-2), endDate: day(1) });
    const agenda = `${api("/calendar")}?from=${day(-1)}&to=${day(5)}`;
    const items = (await ok(h.ana, "GET", agenda)).items;
    expect(items.map((item: { date: string }) => item.date)).toEqual([day(-1), today, day(1)]);
    expect(items[0]).toMatchObject({ kind: "pets.service", done: true, title: "Residencia · Nube", allDay: true, amount: null });
    expect((await ok(h.eva, "GET", agenda)).items).toEqual([]);
  });

  it("RF-MAS-112 (reserva): se apunta al reservar, su gasto lleva la fecha del pago y moverla no lo mueve", async () => {
    const { home, petId, service, api } = await setup();
    const stay = await service({ kind: "BOARDING", startDate: day(10), endDate: day(12), cost: { amountCents: 9_000 } });
    expect(stay).toMatchObject({ startDate: day(10), canCancel: true, cancelledOn: null, cost: { amountCents: 9_000, date: today } });
    expect(await expenseOf(stay.id)).toMatchObject({ amountCents: 9_000, date: today });
    const agenda = async () => (await ok(h.ana, "GET", `${api("/calendar")}?from=${today}&to=${day(40)}`)).items.map((item: { date: string; title: string; done?: boolean }) => [item.date, item.title, item.done === true]);
    // Solo el primer día cuenta como pendiente en «Próximamente».
    expect(await agenda()).toEqual([[day(10), "Residencia · Nube", false], [day(11), "Residencia · Nube", true], [day(12), "Residencia · Nube", true]]);
    const url = home.P(`/service-records/${stay.id}`);
    await ok(h.ana, "PATCH", url, { startDate: day(20), endDate: day(21) });
    expect(await expenseOf(stay.id)).toMatchObject({ date: today });
    await fails(h.ana, "PATCH", url, { kind: "FEE" }, 422);

    // Sin pagar no hay coste; se añade al pagar.
    const later = await service({ startDate: day(5) });
    expect(later.cost).toBeNull();
    await ok(h.ana, "PATCH", home.P(`/service-records/${later.id}`), { cost: { amountCents: 3_000, date: day(-1) } });
    expect(await expenseOf(later.id)).toMatchObject({ amountCents: 3_000, date: day(-1), description: "Peluquería · Nube" });
    // Lo reservado para quien ya no está no sale.
    await setStatus(home, petId, "DECEASED");
    expect(await agenda()).toEqual([]);
  });

  it("RF-MAS-112 (cancelar): sale de la agenda, conserva el gasto salvo que se haya devuelto, y no se repite ni se deshace", async () => {
    const { home, service, api } = await setup();
    const [kept, refunded, started] = [await service({ startDate: day(3), cost: { amountCents: 500 } }), await service({ startDate: today, cost: { amountCents: 700 } }), await service({ startDate: day(-1), endDate: day(3), kind: "BOARDING" })];
    const cancel = (id: string) => home.P(`/service-records/${id}/cancel`);
    await fails(h.eva, "POST", cancel(kept.id), {}, 403);
    await fails(h.ana, "POST", cancel(started.id), {}, 409, "PET_SERVICE_NOT_CANCELLABLE");
    await fails(h.ana, "POST", (await setup()).home.P(`/service-records/${kept.id}/cancel`), {}, 404);
    expect(await ok(h.ana, "POST", cancel(kept.id), {})).toMatchObject({ cancelledOn: today, canCancel: false, cost: { amountCents: 500 } });
    expect(await expenseOf(kept.id)).toMatchObject({ amountCents: 500 });
    // Repetirla no cambia nada, tampoco el gasto.
    expect(await ok(h.ana, "POST", cancel(kept.id), { refunded: true })).toMatchObject({ cost: { amountCents: 500 } });
    const expense = await expenseOf(refunded.id);
    expect(await ok(h.ana, "POST", cancel(refunded.id), { refunded: true })).toMatchObject({ cancelledOn: today, cost: null });
    expect(await integrationDb().selectFrom("expenses_expense").select("id").where("id", "=", expense?.id ?? "").executeTakeFirst()).toBeUndefined();
    await fails(h.ana, "PATCH", home.P(`/service-records/${kept.id}`), { startDate: day(4) }, 409, "PET_SERVICE_CANCELLED");
    expect(await ok(h.ana, "PATCH", home.P(`/service-records/${kept.id}`), { notes: "Nota" })).toMatchObject({ notes: "Nota", cancelledOn: today });
    const items = (await ok(h.ana, "GET", `${api("/calendar")}?from=${day(-2)}&to=${day(9)}`)).items;
    expect(new Set(items.map((item: { ref: { entityId: string } }) => item.ref.entityId))).toEqual(new Set([started.id]));
  });

  it("RF-MAS-112 (reintento): el mismo id no duplica el servicio ni su gasto, tampoco a la vez; con otros datos, 409", async () => {
    const { home, petId, service } = await setup();
    const id = createId();
    const body = { id, petId, kind: "GROOMING", title: "Servicio A", startDate: today, cost: { amountCents: 800 } };
    const url = home.P("/service-records");
    const replies = await Promise.all([1, 2, 3].map(() => h.ana.send("POST", url, body)));
    expect(replies.map((reply) => [reply.status, reply.json.id])).toEqual([[201, id], [201, id], [201, id]]);
    expect(await service(body)).toMatchObject({ id, cost: { amountCents: 800 } });
    expect(await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", home.id).execute()).toHaveLength(1);
    const receipt = await h.ana.upload(home);
    for (const change of [{ title: "Otro" }, { cost: { amountCents: 900 } }, { cost: undefined }, { cost: { amountCents: 800, paidByMemberId: home.berta } }, { cost: { amountCents: 800, date: day(-1) } }, { receiptAttachmentIds: [receipt] }]) await fails(h.ana, "POST", url, { ...body, ...change }, 409, "PET_RECORD_ALREADY_SAVED");
    const other = await setup();
    await fails(h.ana, "POST", other.home.P("/service-records"), { ...body, petId: other.petId }, 409, "PET_RECORD_ALREADY_SAVED");
    await fails(h.ana, "POST", url, { ...body, id: "No vale" }, 422);
  });

  it("RF-MAS-72: el pago de la prima se apunta a la única mascota que cubre o, si son varias, a la póliza", async () => {
    const { home, petId, policy, service } = await setup();
    const second = await h.newPet(home, { name: "Sol" });
    const premium = { petId: undefined, kind: "INSURANCE_PREMIUM", title: "Prima", cost: { amountCents: 10_000 } };
    const single = await policy();
    const shared = await policy({ insurerName: "Aseguradora B", petIds: [petId, second] });
    const one = await service({ ...premium, policyId: single.id });
    expect(one).toMatchObject({ petId, policyId: single.id });
    const both = await service({ ...premium, policyId: shared.id });
    expect(both).toMatchObject({ petId: null, petName: null, policyId: shared.id });
    expect(await h.costOf("serviceRecord", both.id)).toMatchObject({ subjectType: "insurancePolicy", subjectId: shared.id, status: "LINKED" });
    expect(await expenseOf(both.id)).toMatchObject({ amountCents: 10_000 });
    expect(await service({ ...premium, policyId: shared.id, petId: second })).toMatchObject({ petId: second });

    const url = home.P("/service-records");
    await fails(h.ana, "POST", url, { kind: "GROOMING", title: "A", policyId: single.id }, 422);
    await fails(h.ana, "POST", url, { kind: "INSURANCE_PREMIUM", title: "A", policyId: single.id, petId: second }, 422);
    await fails(h.ana, "POST", url, { kind: "INSURANCE_PREMIUM", title: "A", policyId: createId() }, 404);
    await fails(h.ana, "PATCH", home.P(`/service-records/${both.id}`), { kind: "OTHER" }, 422);

    // Al borrar la póliza, el pago compartido se va con ella y su gasto se queda; el de una mascota sigue en ella.
    const expense = await expenseOf(both.id);
    await ok(h.ana, "DELETE", home.P(`/insurance-policies/${shared.id}`));
    await ok(h.ana, "DELETE", home.P(`/insurance-policies/${single.id}`));
    await fails(h.ana, "GET", home.P(`/service-records/${both.id}`), {}, 404);
    expect(await h.costOf("serviceRecord", both.id)).toBeUndefined();
    expect(await integrationDb().selectFrom("expenses_expense").select("id").where("id", "=", expense?.id ?? "").executeTakeFirst()).toBeDefined();
    expect(await ok(h.ana, "GET", home.P(`/service-records/${one.id}`))).toMatchObject({ petId, policyId: null, cost: { amountCents: 10_000 } });
  });

  it("RF-MAS-113 y RF-MAS-114: el desglose suma el total, lo compartido va aparte y lo imputado cuenta una vez", async () => {
    const { home, petId, policy, service, api } = await setup();
    const second = await h.newPet(home, { name: "Sol" });
    await ok(h.ana, "POST", home.P("/visits"), { petId, status: "COMPLETED", visitDate: today, cost: { amountCents: 1_000 } });
    await service({ cost: { amountCents: 200 } });
    await service({ startDate: day(-500), cost: { amountCents: 7 } });
    await service({ petId: undefined, kind: "INSURANCE_PREMIUM", title: "Prima", policyId: (await policy()).id, cost: { amountCents: 30 } });
    await service({ petId: undefined, kind: "INSURANCE_PREMIUM", title: "Prima", policyId: (await policy({ petIds: [petId, second] })).id, cost: { amountCents: 50_000 } });
    const supply = async (owner: string | null) => ok(h.ana, "POST", home.P("/supplies"), { petId: owner, name: "Pienso A", category: "FOOD", packageUnit: "GRAM", restockMode: "MANUAL" });
    await ok(h.ana, "POST", home.P("/supply-purchases"), { supplyId: (await supply(petId)).id, cost: { amountCents: 4_000 } });
    await ok(h.ana, "POST", home.P("/supply-purchases"), { supplyId: (await supply(null)).id, cost: { amountCents: 600 } });
    const expense = await ok(h.ana, "POST", api("/expenses/expenses"), { description: "Cosa A", amountCents: 80_000, date: today });
    await ok(h.ana, "POST", api("/costs/allocate"), { expenseId: expense.id, subject: { moduleId: "pets", entityType: "pet", entityId: petId } });
    await service({ petId: second, cost: { amountCents: 9 } });

    const costs = await ok(h.ana, "GET", home.P(`/pets/${petId}/costs`));
    expect(costs.byOrigin).toEqual([{ origin: "VET", amountCents: 1_000 }, { origin: "SUPPLY", amountCents: 4_000 }, { origin: "SERVICE", amountCents: 207 }, { origin: "INSURANCE", amountCents: 30 }, { origin: "ALLOCATED", amountCents: 80_000 }]);
    expect(costs).toMatchObject({ totalCents: 85_237, last12MonthsCents: 85_230 });
    const summary = await ok(h.ana, "GET", home.P("/costs/summary"));
    expect(summary).toMatchObject({ totalCents: 85_237 + 9 + 50_600, sharedCents: 50_600, otherCents: 0, pets: [{ petId, amountCents: 85_237 }, { petId: second, amountCents: 9 }] });
    // El mismo total que ve Gastos.
    const all = await integrationDb().selectFrom("expenses_expense").select("amountCents").where("householdId", "=", home.id).execute();
    expect(all.reduce((sum, row) => sum + row.amountCents, 0)).toBe(summary.totalCents);

    expect(await ok(h.ana, "GET", home.P(`/costs/summary?from=${day(-600)}&to=${day(-400)}`))).toMatchObject({ totalCents: 7, sharedCents: 0, pets: [{ petId, amountCents: 7 }] });
    await fails(h.ana, "GET", home.P(`/costs/summary?from=${today}&to=${day(-1)}`), {}, 422);
    await fails(h.eva, "GET", home.P("/costs/summary"), {}, 403);
  });

  it("RF-MAS-120 (seguros y reposiciones): la póliza de varias es una línea, sale en cada mascota y lo compartido solo en la del hogar", async () => {
    const { home, petId, policy, upcoming } = await setup();
    const second = await h.newPet(home, { name: "Sol" });
    const row = await policy({ petIds: [petId, second], renewalDate: day(4) });
    const supply = await ok(h.ana, "POST", home.P("/supplies"), { petId: null, name: "Pienso A", category: "FOOD", packageQuantity: 3_000, packageUnit: "GRAM", dailyConsumption: 300, restockMode: "ESTIMATED" });
    await ok(h.ana, "POST", home.P("/supply-purchases"), { supplyId: supply.id });
    expect(await upcoming()).toMatchObject([{ id: `restock:${supply.id}`, petId: null, title: "Pienso A" }, { id: `insurance:${row.id}`, petId: null, dueDate: day(4) }]);
    for (const id of [petId, second]) expect(await upcoming(`?petId=${id}`)).toMatchObject([{ id: `insurance:${row.id}` }]);
  });

  it("RF-MAS-62: la ficha de un contacto enseña sus pólizas y servicios", async () => {
    const { home, policy, service, api } = await setup();
    const contactId = await h.newContact(home, "Mutua A", ["insurer"]);
    await policy({ insurerContactId: contactId });
    await service({ contactId });
    const contact = await ok(h.ana, "GET", api(`/contacts/${contactId}/usages`));
    expect(JSON.stringify(contact)).toContain("insurancePolicy");
    expect(JSON.stringify(contact)).toContain("serviceRecord");
  });
});
