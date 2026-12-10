import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { createId } from "@fogarr/core/lib/ids";
import { directBalances, paymentPlan } from "@fogarr/module-expenses/domain/ledger";
import type { Expense } from "@fogarr/module-expenses/domain/types";
import type { OutboxEntry } from "@/core/db/tables";
import { confirmedExpense, CREATE_EXPENSE_PROCEDURE, failedExpensesFor, pendingExpensesFor } from "@/modules/expenses/data/pending-expenses";
import { expensePermissions } from "@/modules/expenses/data/view";
import { DATABASE_URL, realServer } from "./support";

// Gastos en la APLICACIÓN contra el SERVIDOR REAL compilado: el alta por la cola de escrituras
// con su `id` de cliente e `Idempotency-Key`, el cambio optimista, los saldos, la edición con
// `expectedUpdatedAt` y los pagos son el código de la aplicación (sin React Native); la «red»
// se corta en el `fetch` del cliente y el servidor llega a apagarse a mitad.
// Ana (OWNER) y Bea (MEMBER) comparten un hogar `HOME`; Cris entra como `LIMITED`.
jest.mock("expo-sqlite", () => ({}));

const server = realServer("expenses");
type Phone = Awaited<ReturnType<typeof server.pairedPhone>>;

(DATABASE_URL ? describe : describe.skip)("Gastos en la aplicación contra el servidor real", () => {
  let householdId = "";
  let categoryId = "";
  let ana: Phone;
  let bea: Phone;
  let cris: Phone;
  let anaWeb: { cookie: string };
  const ids = { ana: "", bea: "", cris: "" };

  async function join(name: string): Promise<{ cookie: string; memberId: string }> {
    const invite = await server.json<{ token: string }>(
      await server.web("POST", `/api/v1/households/${householdId}/invites`, { expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, anaWeb.cookie),
      201,
    );
    const user = await server.newWebUser(name);
    await server.json(await server.web("POST", "/api/v1/invites/claim", { token: invite.token }, user.cookie), 200);
    const household = await server.json<{ member: { id: string } }>(await server.web("GET", `/api/v1/households/${householdId}`, undefined, user.cookie), 200);
    return { cookie: user.cookie, memberId: household.member.id };
  }

  beforeAll(async () => {
    await server.start();
    anaWeb = await server.newWebUser("Ana");
    const created = await server.json<{ id: string; member: { id: string } }>(await server.web("POST", "/api/v1/households", { name: "Casa de Ana", type: "HOME" }, anaWeb.cookie), 201);
    householdId = created.id;
    const beaWeb = await join("Bea");
    const crisWeb = await join("Cris");
    await server.json(await server.web("PATCH", `/api/v1/households/${householdId}/members/${crisWeb.memberId}`, { role: "LIMITED" }, anaWeb.cookie), 200);
    ana = await server.pairedPhone(anaWeb);
    bea = await server.pairedPhone(beaWeb);
    cris = await server.pairedPhone(crisWeb);
    ids.ana = (await ana.api.core.households.get({ householdId })).member.id;
    ids.bea = beaWeb.memberId;
    ids.cris = crisWeb.memberId;
    const categories = await ana.api.expenses.categories.list({ householdId });
    categoryId = categories.items.find((category) => category.key === "other")?.id ?? "";
    expect(categoryId).not.toBe("");
  });

  afterAll(async () => {
    await server.stop();
  });

  const createWrite = (id: string, description: string, amountCents: number, paidByMemberId: string, extra: Record<string, unknown> = {}) => ({
    householdId,
    procedure: CREATE_EXPENSE_PROCEDURE,
    input: { householdId, id, description, amountCents, date: "2026-12-10", categoryId, paidByMemberId, ...extra },
  });
  const listAll = async (phone: Phone) => (await phone.api.expenses.expenses.list({ householdId, limit: 100 })).items as Expense[];

  it("RF-GAS-75 CA1 y RF-GAS-01 CA6: alta sin conexión que llega UNA vez aunque se pierda la respuesta y el servidor se apague a mitad", async () => {
    const sent: Array<{ entry: OutboxEntry; result: unknown }> = [];
    const queue = server.phoneOutbox(bea.api, { onSent: (entry, result) => sent.push({ entry, result }) });
    const id = createId();

    // Sin cobertura: el alta se guarda y se ve al instante como pendiente.
    bea.network.online = false;
    await queue.outbox.enqueue(createWrite(id, "Pizzas", 3000, ids.bea));
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 0, waiting: 1 });
    expect(pendingExpensesFor(queue.outbox.snapshot().entries, householdId)).toEqual([expect.objectContaining({ id, description: "Pizzas", amountCents: 3000 })]);

    // Vuelve la red, el servidor crea el gasto… y la respuesta se pierde: la cola reintenta.
    bea.network.online = true;
    bea.network.loseNext = 1;
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 0, waiting: 1 });

    // El servidor se apaga a mitad: el reintento no tiene a quién llegar y sigue esperando.
    await server.stop();
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 0, waiting: 1 });
    expect(queue.outbox.snapshot().entries[0]).toMatchObject({ status: "PENDING" });
    await server.start();

    // Con el servidor de vuelta, el mismo `Idempotency-Key` devuelve la respuesta guardada.
    bea.network.replayed.length = 0;
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 1 });
    expect(bea.network.replayed).toContain("true");
    expect(queue.outbox.snapshot().entries).toEqual([]);
    expect(confirmedExpense(sent[0]!.entry, sent[0]!.result)).toMatchObject({ id, amountCents: 3000 });

    // Un único gasto con ese id y esa descripción, repartido a partes iguales entre los tres.
    const all = await listAll(ana);
    expect(all.filter((expense) => expense.description === "Pizzas")).toHaveLength(1);
    const pizzas = all.find((expense) => expense.id === id);
    expect(pizzas?.splits.reduce((sum, split) => sum + split.amountCents, 0)).toBe(3000);
  });

  it("RF-GAS-75 CA3: un alta que el servidor rechaza queda FAILED con su código, deja de pintarse y no bloquea la siguiente", async () => {
    const queue = server.phoneOutbox(ana.api);
    const bad = createId();
    const good = createId();
    await queue.outbox.enqueue(createWrite(bad, "Con categoría de otro hogar", 500, ids.ana, { categoryId: createId() }));
    await queue.outbox.enqueue(createWrite(good, "Pan", 250, ids.ana));
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 1, failed: 1 });
    const entries = queue.outbox.snapshot().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ status: "FAILED", lastErrorCode: "INVALID_CATEGORY" });
    expect(pendingExpensesFor(entries, householdId)).toEqual([]);
    expect(failedExpensesFor(entries, householdId)).toBe(1);
    expect((await listAll(ana)).some((expense) => expense.id === bad)).toBe(false);
  });

  it("RF-GAS-35 y RF-GAS-36: los saldos y el plan que ve el móvil cuadran con el libro de los gastos y los pagos", async () => {
    const queue = server.phoneOutbox(ana.api);
    // Cena de 100,01 € a partes iguales entre Ana y Bea (el céntimo sobrante lo decide el servidor).
    await queue.outbox.enqueue(
      createWrite(createId(), "Cena", 10001, ids.ana, { split: { strategy: "EQUAL", participants: [{ memberId: ids.ana }, { memberId: ids.bea }] } }),
    );
    // Taxi de 20 € que paga Bea y es solo de Cris.
    await queue.outbox.enqueue(createWrite(createId(), "Taxi", 2000, ids.bea, { split: { strategy: "EXCLUSIVE", participants: [{ memberId: ids.cris }] } }));
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 2 });

    const balances = await bea.api.expenses.balances.get({ householdId });
    const expenses = await listAll(bea);
    const confirmed = (await bea.api.expenses.settlements.list({ householdId, limit: 100 })).items.filter((settlement) => settlement.status === "CONFIRMED");
    const expected = directBalances(expenses, confirmed);
    for (const member of balances.members) expect(member.balanceCents).toBe(expected.get(member.memberId) ?? 0);
    expect(balances.members.reduce((sum, member) => sum + member.balanceCents, 0)).toBe(0);
    expect(balances.plan).toEqual(paymentPlan(balances.members));
  });

  it("RF-GAS-04 CA5: editar con una versión vieja responde EXPENSE_CONFLICT y no pisa el cambio de la otra persona", async () => {
    const created = await ana.api.expenses.expenses.create({ householdId, id: createId(), description: "Luz", amountCents: 6000, date: "2026-12-10", categoryId, paidByMemberId: ids.ana });
    const seenByAna = await ana.api.expenses.expenses.get({ householdId, expenseId: created.id });
    await bea.api.expenses.expenses.update({ householdId, expenseId: created.id, description: "Luz de noviembre", expectedUpdatedAt: seenByAna.updatedAt });
    await expect(
      ana.api.expenses.expenses.update({ householdId, expenseId: created.id, amountCents: 6500, expectedUpdatedAt: seenByAna.updatedAt }),
    ).rejects.toMatchObject({ status: 409, code: "EXPENSE_CONFLICT" });
    const now = await ana.api.expenses.expenses.get({ householdId, expenseId: created.id });
    expect(now).toMatchObject({ description: "Luz de noviembre", amountCents: 6000 });
    // «Volver a cargar» trae la versión nueva y con ella sí se guarda.
    await expect(ana.api.expenses.expenses.update({ householdId, expenseId: created.id, amountCents: 6500, expectedUpdatedAt: now.updatedAt })).resolves.toMatchObject({ amountCents: 6500 });
  });

  it("apartado 7: un miembro LIMITED no ve «Editar» ni «Borrar» en el gasto de otro y el servidor se lo niega; el suyo sí", async () => {
    const theirs = await ana.api.expenses.expenses.create({ householdId, id: createId(), description: "Gas", amountCents: 4000, date: "2026-12-10", categoryId, paidByMemberId: ids.ana });
    const household = await cris.api.core.households.get({ householdId });
    expect(expensePermissions(household, theirs)).toEqual({ edit: false, remove: false });
    await expect(cris.api.expenses.expenses.update({ householdId, expenseId: theirs.id, description: "Mío", expectedUpdatedAt: theirs.updatedAt })).rejects.toMatchObject({ status: 403 });
    await expect(cris.api.expenses.expenses.remove({ householdId, expenseId: theirs.id })).rejects.toMatchObject({ status: 403 });

    const queue = server.phoneOutbox(cris.api);
    const own = createId();
    await queue.outbox.enqueue(createWrite(own, "Helados", 900, ids.cris));
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 1 });
    const mine = await cris.api.expenses.expenses.get({ householdId, expenseId: own });
    expect(expensePermissions(household, mine)).toEqual({ edit: true, remove: true });
    await expect(cris.api.expenses.expenses.update({ householdId, expenseId: own, description: "Helados de chocolate", expectedUpdatedAt: mine.updatedAt })).resolves.toMatchObject({
      description: "Helados de chocolate",
    });
  });

  it("RF-GAS-37 y RF-GAS-38: Bea declara que ha pagado, Ana lo confirma y el saldo se mueve solo entonces; un rechazo no lo mueve", async () => {
    const before = await ana.api.expenses.balances.get({ householdId });
    const beaBefore = before.members.find((member) => member.memberId === ids.bea)!.balanceCents;
    const declared = await bea.api.expenses.settlements.create({ householdId, fromMemberId: ids.bea, toMemberId: ids.ana, amountCents: 1000, date: "2026-12-10", method: "BIZUM", note: null });
    expect(declared).toMatchObject({ status: "PENDING" });
    const pending = await ana.api.expenses.settlements.list({ householdId, status: ["PENDING"], limit: 100 });
    expect(pending.items.find((settlement) => settlement.id === declared.id)?.can.confirm).toBe(true);
    const afterDeclare = await ana.api.expenses.balances.get({ householdId });
    expect(afterDeclare.members.find((member) => member.memberId === ids.bea)).toMatchObject({ balanceCents: beaBefore, pendingOutCents: 1000 });

    await ana.api.expenses.settlements.confirm({ householdId, settlementId: declared.id });
    const afterConfirm = await bea.api.expenses.balances.get({ householdId });
    expect(afterConfirm.members.find((member) => member.memberId === ids.bea)!.balanceCents).toBe(beaBefore + 1000);

    const second = await bea.api.expenses.settlements.create({ householdId, fromMemberId: ids.bea, toMemberId: ids.ana, amountCents: 700, date: "2026-12-10", method: "CASH", note: null });
    await ana.api.expenses.settlements.reject({ householdId, settlementId: second.id, reason: "No me ha llegado" });
    const afterReject = await bea.api.expenses.balances.get({ householdId });
    expect(afterReject.members.find((member) => member.memberId === ids.bea)).toMatchObject({ balanceCents: beaBefore + 1000, pendingOutCents: 0 });
    expect(await bea.api.expenses.settlements.get({ householdId, settlementId: second.id })).toMatchObject({ status: "REJECTED", rejectionReason: "No me ha llegado" });
  });
});
