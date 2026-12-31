import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { integrationDatabaseAvailable } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { startNoticeMailHarness, type Home, type NoticeMailHarness, type Person } from "./notice-mail.harness";

// Aviso de gasto nuevo (docs/spec/02-gastos.md, RF-GAS-60 CA5) por HTTP y contra PostgreSQL real.

const TYPE = "expenses.expense.created";

describe.skipIf(!integrationDatabaseAvailable())("gastos: aviso de gasto nuevo (PostgreSQL)", () => {
  let h: NoticeMailHarness;
  let ana: Person;
  let berta: Person;
  let carlos: Person;
  let casa: Home;

  beforeAll(async () => {
    h = await startNoticeMailHarness("fogarr_expense_notice");
  });
  afterAll(async () => {
    await h?.stop();
  });
  beforeEach(async () => {
    await h.reset();
    await seedExpenses({ db: h.db() });
    [ana, berta, carlos] = [await h.person("Ana"), await h.person("Berta"), await h.person("Carlos")];
    casa = await h.home("Casa", ana, [
      [berta, "MEMBER"],
      [carlos, "MEMBER"],
    ]);
  });

  const url = (rest = "") => `/api/v1/households/${casa.id}/expenses/expenses${rest}`;
  const equal = (...people: Person[]) => ({ strategy: "EQUAL", participants: people.map((who) => ({ memberId: h.memberOf(casa, who) })) });
  async function create(who: Person, body: Record<string, unknown>): Promise<string> {
    const reply = await who.send("POST", url(), { description: "Kiwoko", amountCents: 2998, ...body });
    expect(reply.status, reply.text).toBe(201);
    return String(reply.json.id);
  }
  const notices = () => h.db().selectFrom("core_notification").select(["recipientMemberId", "refId", "pushStatus", "emailStatus"]).where("householdId", "=", casa.id).where("type", "=", TYPE).execute();
  const recipients = async () => (await notices()).map((row) => row.recipientMemberId).sort();
  const ids = (...people: Person[]) => people.map((who) => h.memberOf(casa, who)).sort();

  it("RF-GAS-60 CA5: avisa a quien paga o tiene parte, no a quien lo apunta ni a quien no le afecta, y dice quién, cuánto y qué", async () => {
    const id = await create(ana, { split: equal(berta), notes: "Regalo", purchase: { merchantName: "Tienda secreta" } });
    expect(await recipients()).toEqual(ids(berta));
    const inbox = await berta.send("GET", `/api/v1/households/${casa.id}/notifications`);
    expect(inbox.json.items).toHaveLength(1);
    expect(inbox.json.items[0]).toMatchObject({ title: "Gasto nuevo", path: `/h/${casa.id}/expenses/${id}` });
    expect(inbox.json.items[0].body.replace(/\s/g, " ")).toBe("Ana ha apuntado 29,98 € en «Kiwoko»");
    expect(inbox.text).not.toMatch(/Regalo|Tienda secreta/);

    // Solo mío: nadie se entera. Pagado por otra persona, aunque no participe: ella sí.
    await create(ana, { split: equal(ana) });
    expect(await recipients()).toEqual(ids(berta));
    await create(ana, { paidByMemberId: h.memberOf(casa, carlos), split: equal(ana) });
    expect(await recipients()).toEqual(ids(berta, carlos));
  });

  it("RF-GAS-60 CA5: repetir el alta no repite el aviso; editar no avisa y borrar cancela lo que no ha salido", async () => {
    expect((await h.prefer(berta, casa.id, { rows: [{ scope: TYPE, email: true }] })).status).toBe(200);
    const body = { id: createId(), split: equal(ana, berta) };
    const id = await create(ana, body);
    await ana.send("POST", url(), { description: "Kiwoko", amountCents: 2998, ...body });
    expect((await ana.send("PATCH", url(`/${id}`), { amountCents: 3000 })).status).toBe(200);
    expect(await notices()).toMatchObject([{ refId: id, emailStatus: "PENDING" }]);
    expect((await ana.send("DELETE", url(`/${id}`))).status).toBe(200);
    expect((await notices()).map((row) => row.emailStatus)).toEqual(["SKIPPED"]);
  });

  it("RF-GAS-60 CA5: una descripción de 200 emojis no impide apuntar el gasto: el aviso la lleva recortada", async () => {
    await create(ana, { description: "🏠".repeat(200), split: equal(berta) });
    const [row] = await h.db().selectFrom("core_notification").select("params").where("householdId", "=", casa.id).where("type", "=", TYPE).execute();
    expect(row?.params).toMatchObject({ description: "🏠".repeat(100) });
  });

  it("RF-NUC-94, RF-GAS-60 CA5: se apaga sin perder los avisos de pagos, y quien ya había apagado Gastos no empieza a recibirlo", async () => {
    await h.phone(berta);
    await h.phone(carlos);
    expect((await h.prefer(berta, casa.id, { rows: [{ scope: TYPE, push: false }] })).status).toBe(200);
    expect((await h.prefer(carlos, casa.id, { rows: [{ scope: "expenses", push: false }] })).status).toBe(200);
    await create(ana, { split: equal(berta, carlos) });
    expect((await notices()).map((row) => row.pushStatus)).toEqual(["SKIPPED", "SKIPPED"]);
    const paid = await ana.send("POST", `/api/v1/households/${casa.id}/expenses/settlements`, { toMemberId: h.memberOf(casa, berta), amountCents: 100 });
    expect(paid.status, paid.text).toBe(201);
    const [row] = await h.db().selectFrom("core_notification").select("pushStatus").where("type", "=", "expenses.settlement.requested").where("householdId", "=", casa.id).execute();
    expect(row?.pushStatus).toBe("PENDING");
  });
});
