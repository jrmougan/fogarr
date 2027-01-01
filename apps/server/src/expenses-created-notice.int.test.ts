import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, zonedInstant } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { integrationDatabaseAvailable } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { materializeRecurring } from "@/modules/expenses/server/recurring.job";
import { startNoticeMailHarness, type Home, type NoticeMailHarness, type Person } from "./notice-mail.harness";

// Aviso de gasto nuevo (docs/spec/02-gastos.md, RF-GAS-60 CA5 y CA6) por HTTP y contra PostgreSQL real.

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

  const zone = "Europe/Madrid";
  const today = () => todayIn(zone, new Date());
  /** El trabajo, a una hora del hogar de dentro de `days` días. */
  const materializeAt = (days: number, time: string) => materializeRecurring({}, { now: zonedInstant(addToPlainDate(today(), { days }), time, zone), signal: new AbortController().signal } as Parameters<typeof materializeRecurring>[1]);
  const recurred = () =>
    h
      .db()
      .selectFrom("core_notification")
      .select(["recipientMemberId", "refId", "params", "pushStatus", "pushNextAttemptAt", "emailStatus", "emailNextAttemptAt"])
      .where("householdId", "=", casa.id)
      .where("titleKey", "=", "expenses.notifications.expenseRecurred.title")
      .execute();

  it("RF-GAS-60 CA6: el gasto que crea una serie avisa a todos los que afecta, también a quien la creó, una vez y desde las 09:00", async () => {
    await h.phone(berta);
    expect((await h.prefer(berta, casa.id, { rows: [{ scope: TYPE, email: true }] })).status).toBe(200);
    await create(ana, { description: "Internet", amountCents: 4300, split: { strategy: "CUSTOM", participants: [{ memberId: h.memberOf(casa, ana), value: 2750 }, { memberId: h.memberOf(casa, berta), value: 1550 }] }, recurrence: { unit: "WEEK" } });
    expect(await recurred()).toEqual([]);

    await materializeAt(7, "00:05");
    await materializeAt(7, "01:05");
    const rows = await recurred();
    expect(rows.map((row) => row.recipientMemberId).sort()).toEqual(ids(ana, berta));
    const nine = zonedInstant(addToPlainDate(today(), { days: 7 }), "09:00", zone);
    expect(rows.find((row) => row.recipientMemberId === h.memberOf(casa, berta))).toMatchObject({ pushStatus: "PENDING", pushNextAttemptAt: nine, emailStatus: "PENDING", emailNextAttemptAt: nine });
    const inbox = await ana.send("GET", `/api/v1/households/${casa.id}/notifications`);
    const other = await berta.send("GET", `/api/v1/households/${casa.id}/notifications`);
    expect(other.json.items[0].body.replace(/\s/g, " ")).toBe("43,00 € en «Internet». Tu parte: 15,50 €");
    expect(inbox.json.items[0]).toMatchObject({ title: "Gasto recurrente apuntado", path: `/h/${casa.id}/expenses/${rows[0]?.refId}` });
    expect(inbox.json.items[0].body.replace(/\s/g, " ")).toBe("43,00 € en «Internet». Tu parte: 27,50 €");

    // Borrarlo antes de las 09:00 cancela lo que esperaba.
    expect((await ana.send("DELETE", url(`/${rows[0]?.refId}`))).status).toBe(200);
    expect((await recurred()).map((row) => [row.pushStatus, row.emailStatus])).toEqual([["SKIPPED", "SKIPPED"], ["SKIPPED", "SKIPPED"]]);
  });

  it("RF-GAS-60 CA6: de varias atrasadas solo avisa la última, sin esperar si ya han pasado las 09:00; una serie solo mía me avisa a mí", async () => {
    await h.phone(ana);
    await create(ana, { description: "Gimnasio", split: equal(ana), recurrence: { unit: "WEEK" } });
    await materializeAt(21, "12:05");
    const created = await h.db().selectFrom("expenses_expense").select(["id", "date"]).where("householdId", "=", casa.id).orderBy("date", "desc").execute();
    expect(created).toHaveLength(4);
    expect(await recurred()).toMatchObject([{ recipientMemberId: h.memberOf(casa, ana), refId: created[0]?.id, pushStatus: "PENDING", pushNextAttemptAt: null }]);
    const inbox = await ana.send("GET", `/api/v1/households/${casa.id}/notifications`);
    expect(inbox.json.items[0].body.replace(/\s/g, " ")).toBe("29,98 € en «Gimnasio»");
  });

  it("RF-GAS-60 CA6, RF-NUC-94: «Gastos nuevos» apagado calla también los de las series", async () => {
    await h.phone(berta);
    expect((await h.prefer(berta, casa.id, { rows: [{ scope: TYPE, push: false }] })).status).toBe(200);
    await create(ana, { split: equal(berta), recurrence: { unit: "WEEK" } });
    await materializeAt(7, "10:05");
    expect((await recurred()).find((row) => row.recipientMemberId === h.memberOf(casa, berta))).toMatchObject({ pushStatus: "SKIPPED" });
  });
});
