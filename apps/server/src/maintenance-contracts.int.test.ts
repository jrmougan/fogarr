import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { Contract } from "@fogarr/module-maintenance/domain/types";
import { upload } from "@/core/attachments";
import { createTranslatorFactory } from "@/core/i18n";
import { scanReminders } from "@/core/reminders";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, waitForLockWaiters } from "@/core/testing/integration";
import { expiringContractsBlock, syncContractReminders } from "@/modules/maintenance/server/contract-records";
import { reconcileHousehold } from "@/modules/maintenance/server/reconcile.job";
import { moduleMessages } from "@/modules/messages";
import { startTasksHarness, type Home, type TasksHarness, type User } from "./maintenance-tasks.harness";
import { withoutGenerated } from "@/core/testing/generated";

// Contratos de Mantenimiento (RF-MAN-45, RF-MAN-46 y lo suyo de RF-MAN-02, 43 y 54) por la API HTTP,
// contra PostgreSQL REAL. Ana es OWNER; Berta, ADMIN; Carlos, MEMBER; Eva, LIMITED.

const TZ = "Europe/Madrid";
const CUPS = "ES0021000000000001AA";
const PDF = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";

describe.skipIf(!integrationDatabaseAvailable())("mantenimiento: contratos (PostgreSQL)", () => {
  let h: TasksHarness;
  beforeAll(async () => {
    h = await startTasksHarness("fogarr_man_contracts");
  });
  afterAll(async () => {
    await h?.stop();
  });

  const today = () => todayIn(TZ, new Date());
  const day = (days: number) => addToPlainDate(today(), { days });
  /** El mediodía de un día, como «ahora». */
  const noon = (date: string) => new Date(`${date}T12:00:00.000Z`);

  async function ok<T = Contract>(user: User, method: string, url: string, body?: unknown): Promise<T> {
    const reply = await user.send(method, url, body);
    expect(reply.status, `${method} ${url}: ${reply.text}`).toBeLessThan(300);
    return reply.json as T;
  }
  async function fails(user: User, method: string, url: string, body: unknown, status: number, code?: string): Promise<void> {
    const reply = await user.send(method, url, body);
    expect(reply.status, `${method} ${url}: ${reply.text}`).toBe(status);
    if (code) expect(reply.json.code).toBe(code);
  }
  const create = (home: Home, body: Record<string, unknown> = {}, user = h.carlos) => ok(user, "POST", home.M("/contracts"), { kind: "ELECTRICITY", name: "Luz", ...body });
  const list = async (home: Home, query = "", user = h.carlos) => ok<{ items: Contract[]; nextCursor: string | null }>(user, "GET", home.M(`/contracts${query}`));
  const property = async (home: Home, name = "Pueblo") => (await ok<{ id: string }>(h.ana, "POST", home.M("/properties"), { name })).id;

  /** Recordatorios de un contrato, con sus asignados. */
  async function reminders(contractId: string, status: "PENDING" | "ALL" = "PENDING") {
    const rows = await integrationDb().selectFrom("core_reminder").selectAll().where("refType", "=", "contract").where("refId", "=", contractId).orderBy("kind").orderBy("createdAt").execute();
    const wanted = status === "ALL" ? rows : rows.filter((row) => row.status === "PENDING");
    const assignees = await integrationDb().selectFrom("core_reminder_assignee").selectAll().where("reminderId", "in", [...rows.map((row) => row.id), ""]).execute();
    return wanted.map((row) => ({ ...row, assignees: assignees.filter((item) => item.reminderId === row.id).map((item) => item.memberId) }));
  }
  const renewals = async (contractId: string) => (await reminders(contractId)).filter((row) => row.kind === "maintenance.contract.renewal");

  it("RF-MAN-45 (a y c): basta tipo y nombre, en la vivienda por defecto; los datos son los del tipo y cambiar de tipo quita los demás", async () => {
    const home = await h.newHome();
    const bare = await create(home);
    expect(bare).toMatchObject({ kind: "ELECTRICITY", name: "Luz", propertyId: home.propertyId, status: "ACTIVE", renewalDate: null, cancelBy: null, autoRenews: true, termMonths: 12, noticeDays: 0, details: {}, recentBills: [], billCount: 0, byYear: [], endedOn: null, expiresSoon: false });
    await fails(h.carlos, "POST", home.M("/contracts"), { kind: "GAS" }, 400);

    const full = await create(home, { details: { cups: CUPS.toLowerCase(), contractedPowerW: 4600, tariff: "2.0TD" }, contractNumber: "C-77", billingPeriod: "MONTHLY", amountCents: 6500, notes: "Domiciliado" });
    expect(full).toMatchObject({ details: { cups: CUPS, contractedPowerW: 4600, tariff: "2.0TD" }, contractNumber: "C-77", billingPeriod: "MONTHLY", amountCents: 6500 });
    await fails(h.carlos, "POST", home.M("/contracts"), { kind: "WATER", name: "Agua", details: { cups: CUPS } }, 422);
    await fails(h.carlos, "PATCH", home.M(`/contracts/${full.id}`), { details: { assistancePhone: "900" } }, 422);
    // Se comprueban con el tipo que queda, no con el que tenía.
    await fails(h.carlos, "PATCH", home.M(`/contracts/${full.id}`), { kind: "WATER", details: { cups: CUPS } }, 422);
    expect(await ok(h.carlos, "PATCH", home.M(`/contracts/${full.id}`), { kind: "WATER" })).toMatchObject({ kind: "WATER", details: { tariff: "2.0TD" }, contractNumber: "C-77" });
    // `details` sustituye a los anteriores.
    expect((await ok(h.carlos, "PATCH", home.M(`/contracts/${full.id}`), { details: {} })).details).toEqual({});
  });

  it("RF-MAN-45 (b): el titular es un miembro activo o un texto, y poner uno vacía el otro", async () => {
    const home = await h.newHome();
    await fails(h.carlos, "POST", home.M("/contracts"), { kind: "GAS", name: "Gas", holderMemberId: home.ana, holderName: "Casero" }, 422);
    await fails(h.carlos, "POST", home.M("/contracts"), { kind: "GAS", name: "Gas", holderMemberId: (await h.newHome()).ana }, 422);
    const { id } = await create(home, { holderMemberId: home.ana });
    const patch = (body: unknown) => ok(h.carlos, "PATCH", home.M(`/contracts/${id}`), body);
    expect(await patch({ holderName: "Casero" })).toMatchObject({ holderMemberId: null, holderName: "Casero" });
    expect(await patch({ holderMemberId: home.berta })).toMatchObject({ holderMemberId: home.berta, holderName: null });
    expect(await patch({ holderMemberId: null })).toMatchObject({ holderMemberId: null, holderName: null });
  });

  it("RF-MAN-45 (d) y RF-MAN-43 (c y d, contratos): el elemento cubierto es de la misma vivienda y no está retirado; el contacto, del hogar", async () => {
    const [home, other] = [await h.newHome(), await h.newHome()];
    const pueblo = await property(home);
    const boiler = await h.newAsset(home, "Caldera");
    const covered = await create(home, { kind: "SERVICE_CONTRACT", name: "Mantenimiento", coveredAssetId: boiler });
    expect(covered).toMatchObject({ coveredAssetId: boiler, coveredAssetName: "Caldera" });
    await fails(h.carlos, "POST", home.M("/contracts"), { kind: "SERVICE_CONTRACT", name: "X", propertyId: pueblo, coveredAssetId: boiler }, 422);
    await fails(h.carlos, "PATCH", home.M(`/contracts/${covered.id}`), { propertyId: pueblo }, 422);
    await fails(h.carlos, "POST", home.M("/contracts"), { kind: "OTHER", name: "X", coveredAssetId: await h.newAsset(home, "Vieja", { status: "RETIRED", retiredOn: today() }) }, 422);
    await fails(h.carlos, "POST", home.M("/contracts"), { kind: "OTHER", name: "X", coveredAssetId: await h.newAsset(other, "Ajena") }, 404);
    // El que ya cubría se puede retirar después sin estorbar a la edición.
    await integrationDb().updateTable("maintenance_asset").set({ status: "RETIRED", retiredOn: today() }).where("id", "=", boiler).execute();
    expect(await ok(h.carlos, "PATCH", home.M(`/contracts/${covered.id}`), { name: "Revisión", coveredAssetId: boiler })).toMatchObject({ name: "Revisión", coveredAssetId: boiler });
    expect(await ok(h.carlos, "PATCH", home.M(`/contracts/${covered.id}`), { propertyId: pueblo, coveredAssetId: null })).toMatchObject({ propertyId: pueblo, coveredAssetId: null });

    const contactOf = async (target: Home) => (await ok<{ id: string }>(h.ana, "POST", `/api/v1/households/${target.id}/contacts`, { name: "Climas Pérez", kinds: ["hvac"], phone: "600000000" })).id;
    await fails(h.carlos, "POST", home.M("/contracts"), { kind: "OTHER", name: "X", contactId: await contactOf(other) }, 404);
    const contactId = await contactOf(home);
    expect(await ok(h.carlos, "PATCH", home.M(`/contracts/${covered.id}`), { contactId })).toMatchObject({ contact: { name: "Climas Pérez", phone: "600000000" } });
    expect((await list(home, `?contactId=${contactId}`)).items.map((item) => item.id)).toEqual([covered.id]);
    await ok(h.ana, "DELETE", `/api/v1/households/${home.id}/contacts/${contactId}`);
    expect(await ok(h.carlos, "GET", home.M(`/contracts/${covered.id}`))).toMatchObject({ contactId: null, contact: null });
  });

  it("RF-MAN-46 (e): la lista va por renovación, los que no tienen al final, pagina sin repetir ni saltarse nada y destaca los de 60 días", async () => {
    const home = await h.newHome();
    const dates = [day(61), null, day(60), day(-3), null, day(60), day(400), null];
    for (const [index, renewalDate] of dates.entries()) await create(home, { name: `C${index}`, renewalDate });
    const ended = await create(home, { name: "Viejo", renewalDate: day(1) });
    await ok(h.carlos, "POST", home.M(`/contracts/${ended.id}/end`), { endedOn: today() });

    const all = (await list(home, "?limit=50")).items;
    expect(all.map((item) => item.renewalDate)).toEqual([day(-3), day(60), day(60), day(61), day(400), null, null, null]);
    expect(all.map((item) => item.expiresSoon)).toEqual([true, true, true, false, false, false, false, false]);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: Contract[]; nextCursor: string | null } = await list(home, `?limit=3${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all.map((item) => item.id));
    expect((await list(home, "?status=ENDED")).items.map((item) => item.id)).toEqual([ended.id]);
    expect((await list(home, "?status=ALL&limit=50")).items).toHaveLength(9);
    expect((await list(home, `?cursor=${createId()}`)).items).toEqual([]);

    const block = await expiringContractsBlock(await h.contextOf(h.carlos, home), { limit: 2 });
    expect(block).toMatchObject({ total: 3, items: [{ name: "C3" }, {}] });
    expect(await expiringContractsBlock(await h.contextOf(h.eva, home), { limit: 2 })).toBeNull();
  });

  it("RF-MAN-46 (a y b) y RF-MAN-54: el aviso vence el último día para cancelar, con el ajuste del hogar, y su título escribe las dos fechas en el idioma de quien lee", async () => {
    const home = await h.newHome();
    await ok(h.berta, "PUT", home.M("/settings"), { contractLeadTimes: [20_160] });
    const { id } = await create(home, { name: "Seguro", kind: "HOME_INSURANCE", renewalDate: "2099-03-14", noticeDays: 30, commitmentEndDate: "2099-01-31", holderMemberId: home.berta });
    const [commitment, renewal] = await reminders(id);
    expect(renewal).toMatchObject({ kind: "maintenance.contract.renewal", dueDate: "2099-02-12", leadTimes: [20_160], dedupeKey: `maintenance:contract:${id}:renewal`, assignees: [home.berta] });
    expect(commitment).toMatchObject({ kind: "maintenance.contract.commitment", dueDate: "2099-01-31", leadTimes: [10_080], assignees: [home.berta] });

    const titleOf = async () => (await ok<{ items: Array<{ kind: string; title: string }> }>(h.ana, "GET", `/api/v1/households/${home.id}/reminders?refModule=maintenance&refType=contract&refId=${id}`)).items.map((item) => item.title);
    expect(await titleOf()).toEqual(["Fin de permanencia: Seguro", "Seguro se renueva el 14 de marzo de 2099. Para cancelarlo, avisa antes del 12 de febrero de 2099"]);
    // El mismo recordatorio, con otro traductor: ni una fecha ISO ni el idioma de quien lo creó.
    const english = (await createTranslatorFactory(moduleMessages))("en")(String(renewal?.titleKey), renewal?.titleParams as Record<string, number>);
    expect(english).toContain("March 14, 2099");

    // Sin preaviso no hay una fecha límite distinta de la que contar.
    await ok(h.carlos, "PATCH", home.M(`/contracts/${id}`), { noticeDays: 0, commitmentEndDate: null });
    expect(await titleOf()).toEqual(["Seguro se renueva el 14 de marzo de 2099"]);
    await ok(h.carlos, "PATCH", home.M(`/contracts/${id}`), { autoRenews: false, noticeDays: 30 });
    expect(await titleOf()).toEqual(["Seguro vence el 14 de marzo de 2099. Para renegociarlo, avisa antes del 12 de febrero de 2099"]);
    // Cambiar la fecha mueve el mismo aviso.
    await ok(h.carlos, "PATCH", home.M(`/contracts/${id}`), { renewalDate: "2099-06-30" });
    expect(await renewals(id)).toMatchObject([{ id: renewal?.id, dueDate: "2099-05-31" }]);
    await ok(h.carlos, "PATCH", home.M(`/contracts/${id}`), { renewalDate: null });
    expect(await reminders(id)).toEqual([]);
  });

  it("RF-MAN-46 (a, asignados): sin titular, con uno sin cuenta o con uno que se ha ido, el aviso es de todos", async () => {
    const home = await h.newHome();
    const noAccount = await h.join(home.id, null, "MEMBER");
    // Una persona LIMITED puede ser titular, pero no lee contratos: el aviso no puede quedarse en ella.
    for (const holder of [{}, { holderName: "Casero" }, { holderMemberId: noAccount }, { holderMemberId: home.eva }]) {
      const { id } = await create(home, { renewalDate: day(90), ...holder });
      expect((await renewals(id)).map((row) => row.assignees)).toEqual([[]]);
    }
    const { id } = await create(home, { renewalDate: day(90), holderMemberId: home.berta });
    expect((await renewals(id)).map((row) => row.assignees)).toEqual([[home.berta]]);
    await integrationDb().updateTable("core_member").set({ status: "LEFT" }).where("id", "=", home.berta).execute();
    await reconcileHousehold(h.source(home));
    expect((await renewals(id)).map((row) => row.assignees)).toEqual([[]]);
  });

  it("RF-MAN-46 (a, fechas pasadas): pasado el día límite no nace un aviso viejo; el que ya había sigue hasta la renovación", async () => {
    const home = await h.newHome();
    // Se guarda hoy con el preaviso ya vencido.
    const late = await create(home, { renewalDate: day(10), noticeDays: 30, commitmentEndDate: day(-1) });
    expect(await reminders(late.id, "ALL")).toEqual([]);
    const contract = await create(home, { renewalDate: day(40), noticeDays: 30, commitmentEndDate: day(15) });
    const sync = (date: string) => syncContractReminders(h.source(home, noon(date)), "all");
    await sync(day(10));
    expect(await reminders(contract.id)).toHaveLength(2);
    // Vencidos el límite (10) y la permanencia (15), queda el de renovar.
    await sync(day(20));
    expect((await reminders(contract.id)).map((row) => row.kind)).toEqual(["maintenance.contract.renewal"]);
    await sync(day(40));
    expect(await renewals(contract.id)).toHaveLength(1);
    await sync(day(41));
    expect(await reminders(contract.id)).toEqual([]);
    expect(await reminders(late.id, "ALL")).toEqual([]);
  });

  it("RF-MAN-46 (a): conciliar repone lo que falta y, si todo está bien, no escribe nada", async () => {
    const home = await h.newHome();
    const { id } = await create(home, { renewalDate: day(90), noticeDays: 30, commitmentEndDate: day(50) });
    const ended = await create(home, { renewalDate: day(90) });
    await ok(h.carlos, "POST", home.M(`/contracts/${ended.id}/end`), { endedOn: today() });
    const snapshot = async () => JSON.stringify([await reminders(id, "ALL"), await reminders(ended.id, "ALL")]);
    const before = await snapshot();
    await reconcileHousehold(h.source(home, new Date(Date.now() + 60_000)));
    expect(await snapshot()).toBe(before);
    // Marcarlo hecho es informativo: no vuelve con la misma fecha ni cambia el contrato.
    const [renewal] = await renewals(id);
    await ok(h.carlos, "POST", `/api/v1/households/${home.id}/reminders/${renewal?.id}/complete`, {});
    await reconcileHousehold(h.source(home));
    expect(await renewals(id)).toEqual([]);
    expect(await ok(h.carlos, "GET", home.M(`/contracts/${id}`))).toMatchObject({ renewalDate: day(90), status: "ACTIVE" });

    await integrationDb().deleteFrom("core_reminder").where("refId", "in", [id, ended.id]).execute();
    await reconcileHousehold(h.source(home));
    expect(await reminders(id)).toHaveLength(2);
    expect(await reminders(ended.id)).toEqual([]);
  });

  it("RF-MAN-46 (c): renovar adelanta un periodo, permite cambiar el importe y recrea el aviso; no vale una fecha anterior", async () => {
    const home = await h.newHome();
    const contract = await create(home, { renewalDate: "2098-08-31", termMonths: 6, noticeDays: 15, amountCents: 30_000 });
    const renew = home.M(`/contracts/${contract.id}/renew`);
    // El de este ciclo ya se marcó: el siguiente es otro.
    const [seen] = await renewals(contract.id);
    await ok(h.carlos, "POST", `/api/v1/households/${home.id}/reminders/${seen?.id}/complete`, {});
    expect(await ok(h.carlos, "POST", renew, { currentRenewalDate: "2098-08-31", amountCents: 32_000 })).toMatchObject({ renewalDate: "2099-02-28", cancelBy: "2099-02-13", amountCents: 32_000 });
    expect(await renewals(contract.id)).toMatchObject([{ dueDate: "2099-02-13", status: "PENDING" }]);
    await fails(h.carlos, "POST", renew, { currentRenewalDate: "2098-08-31" }, 409, "CONTRACT_RENEWAL_CHANGED");
    await fails(h.carlos, "POST", renew, { currentRenewalDate: "2099-02-28", newRenewalDate: "2099-02-28" }, 422);
    expect(await ok(h.carlos, "POST", renew, { currentRenewalDate: "2099-02-28", newRenewalDate: "2100-01-01" })).toMatchObject({ renewalDate: "2100-01-01", amountCents: 32_000 });
    await fails(h.carlos, "POST", home.M(`/contracts/${(await create(home)).id}/renew`), { currentRenewalDate: today() }, 409, "CONTRACT_WITHOUT_RENEWAL");
    const events = await h.activity(home, "maintenance.contract.renewed");
    expect(events.map((row) => row.changes)).toEqual([{ renewalDate: { from: "2098-08-31", to: "2099-02-28" } }, { renewalDate: { from: "2099-02-28", to: "2100-01-01" } }]);
    // Con la fecha máxima no se sale del rango.
    const last = await create(home, { renewalDate: "2199-12-31" });
    await fails(h.carlos, "POST", home.M(`/contracts/${last.id}/renew`), { currentRenewalDate: "2199-12-31" }, 422);
  });

  it("RF-MAN-46 (c, a la vez): dos renovaciones simultáneas adelantan un solo periodo", async () => {
    const home = await h.newHome();
    const contract = await create(home, { renewalDate: "2098-05-01" });
    const held = await holdInTransaction((trx) => trx.selectFrom("maintenance_contract").select("id").where("id", "=", contract.id).forUpdate().execute());
    const replies = [h.ana, h.carlos].map((user) => user.send("POST", home.M(`/contracts/${contract.id}/renew`), { currentRenewalDate: "2098-05-01" }));
    await waitForLockWaiters(2);
    await held.release();
    expect((await Promise.all(replies)).map((reply) => reply.status).sort()).toEqual([200, 409]);
    expect(await ok(h.carlos, "GET", home.M(`/contracts/${contract.id}`))).toMatchObject({ renewalDate: "2099-05-01" });
    expect(await renewals(contract.id)).toMatchObject([{ dueDate: "2099-05-01" }]);
  });

  it("RF-MAN-46 (d): la baja cancela los avisos y se puede editar; reabrir los recupera", async () => {
    const home = await h.newHome();
    const contract = await create(home, { renewalDate: day(90), commitmentEndDate: day(40) });
    const url = home.M(`/contracts/${contract.id}`);
    expect(await ok(h.carlos, "POST", `${url}/end`, { endedOn: day(20) })).toMatchObject({ status: "ENDED", endedOn: day(20), expiresSoon: false });
    expect(await reminders(contract.id)).toEqual([]);
    await fails(h.carlos, "POST", `${url}/end`, { endedOn: today() }, 409, "CONTRACT_ENDED");
    await fails(h.carlos, "POST", `${url}/renew`, { currentRenewalDate: day(90) }, 409, "CONTRACT_ENDED");
    expect(await ok(h.carlos, "PATCH", url, { notes: "Router devuelto", renewalDate: day(95) })).toMatchObject({ status: "ENDED", notes: "Router devuelto" });
    expect(await reminders(contract.id)).toEqual([]);
    expect(await ok(h.carlos, "POST", `${url}/reopen`)).toMatchObject({ status: "ACTIVE", endedOn: null });
    expect(await reminders(contract.id)).toMatchObject([{ dueDate: day(40) }, { dueDate: day(95) }]);
    expect(await ok(h.carlos, "POST", `${url}/reopen`)).toMatchObject({ status: "ACTIVE" });
  });

  it("RF-MAN-02 (e, contratos) y RF-MAN-46: archivar la vivienda calla sus avisos y recuperarla los devuelve; archivada no admite contratos nuevos", async () => {
    const home = await h.newHome();
    const pueblo = await property(home);
    const contract = await create(home, { propertyId: pueblo, renewalDate: day(90) });
    const elsewhere = await create(home, { renewalDate: day(90) });
    await ok(h.ana, "POST", home.M(`/properties/${pueblo}/archive`));
    expect(await reminders(contract.id)).toEqual([]);
    expect(await reminders(elsewhere.id)).toHaveLength(1);
    expect((await list(home)).items.map((item) => item.id)).toEqual([elsewhere.id]);
    expect((await list(home, `?propertyId=${pueblo}`)).items.map((item) => item.id)).toEqual([contract.id]);
    await fails(h.carlos, "POST", home.M("/contracts"), { kind: "GAS", name: "Gas", propertyId: pueblo }, 409, "PROPERTY_ARCHIVED");
    await fails(h.carlos, "PATCH", home.M(`/contracts/${elsewhere.id}`), { propertyId: pueblo }, 409, "PROPERTY_ARCHIVED");
    // Corregirlo sin sacarlo de ella vale, y sigue callado.
    await ok(h.carlos, "PATCH", home.M(`/contracts/${contract.id}`), { renewalDate: day(100) });
    expect(await reminders(contract.id)).toEqual([]);
    await ok(h.ana, "POST", home.M(`/properties/${pueblo}/unarchive`));
    expect(await reminders(contract.id)).toMatchObject([{ dueDate: day(100) }]);
  });

  it("RF-MAN-46 (a la vez): archivar la vivienda mientras se editan y renuevan sus contratos no se interbloquea ni deja avisos vivos", async () => {
    const home = await h.newHome();
    for (let round = 0; round < 4; round += 1) {
      const pueblo = await property(home, `Pueblo ${round}`);
      const contracts = await Promise.all([0, 1, 2].map(() => create(home, { propertyId: pueblo, renewalDate: "2098-05-01" })));
      const replies = await Promise.all([
        h.ana.send("POST", home.M(`/properties/${pueblo}/archive`), {}),
        ...contracts.map((contract) => h.carlos.send("PATCH", home.M(`/contracts/${contract.id}`), { renewalDate: "2098-06-01", holderMemberId: home.carlos })),
        ...contracts.map((contract) => h.berta.send("POST", home.M(`/contracts/${contract.id}/renew`), { currentRenewalDate: "2098-05-01" })),
        reconcileHousehold(h.source(home)).then(() => ({ status: 200, text: "" })),
      ]);
      expect(replies.filter((reply) => reply.status >= 500).map((reply) => reply.text)).toEqual([]);
      for (const contract of contracts) expect(await reminders(contract.id)).toEqual([]);
    }
  });

  it("RF-MAN-43 (b, a la vez): borrar el contacto de varias tareas y contratos mientras se archiva la vivienda y se concilia no se interbloquea", async () => {
    const home = await h.newHome();
    const contacts = `/api/v1/households/${home.id}/contacts`;
    for (let round = 0; round < 12; round += 1) {
      const pueblo = await property(home, `Pueblo ${round}`);
      const { id: contactId } = await ok<{ id: string }>(h.ana, "POST", contacts, { name: "Climas Pérez", kinds: ["hvac"] });
      for (let index = 0; index < 3; index += 1) {
        await create(home, { propertyId: pueblo, renewalDate: "2098-05-01", contactId });
        await ok(h.ana, "POST", home.M("/tasks"), { propertyId: pueblo, title: `Tarea ${index}`, dueDate: day(30), contactId });
      }
      const replies = await Promise.all([
        h.ana.send("DELETE", `${contacts}/${contactId}`, {}),
        h.ana.send("POST", home.M(`/properties/${pueblo}/archive`), {}),
        reconcileHousehold(h.source(home)).then(() => ({ status: 200, text: "" })),
      ]);
      expect(replies.map((reply) => [reply.status, reply.text]).filter(([status]) => Number(status) >= 300)).toEqual([]);
    }
  });

  it("RF-MAN-45 (documentos): la póliza va con su papel, sustituir el conjunto suelta lo demás y borrar el contrato la libera", async () => {
    const home = await h.newHome();
    const file = async () => (await upload(await h.contextOf(h.carlos, home), new File([PDF], "poliza.pdf", { type: "application/pdf" }))).id;
    const [first, second] = [await file(), await file()];
    const { id } = await create(home, { documentAttachmentIds: [first] });
    const links = async () => (await integrationDb().selectFrom("core_attachment_link").select(["attachmentId", "role"]).where("refId", "=", id).execute()).map((row) => [row.attachmentId, row.role]);
    expect(await links()).toEqual([[first, "document"]]);
    await ok(h.carlos, "PATCH", home.M(`/contracts/${id}`), { documentAttachmentIds: [second] });
    expect(await links()).toEqual([[second, "document"]]);
    await ok(h.berta, "DELETE", home.M(`/contracts/${id}`));
    expect(await links()).toEqual([]);
  });

  it("RF-MAN-45 y RF-MAN-46 (permisos): LIMITED no ve contratos; MEMBER los lleva; borrarlos es de ADMIN", async () => {
    const home = await h.newHome();
    const contract = await create(home, { renewalDate: day(90), amountCents: 100 });
    const url = home.M(`/contracts/${contract.id}`);
    await fails(h.eva, "GET", home.M("/contracts"), undefined, 403);
    await fails(h.eva, "GET", url, undefined, 403);
    await fails(h.eva, "POST", home.M("/contracts"), { kind: "GAS", name: "Gas" }, 403);
    await fails(h.eva, "PATCH", url, { name: "X" }, 403);
    await fails(h.eva, "POST", `${url}/renew`, { currentRenewalDate: day(90) }, 403);
    await fails(h.eva, "POST", `${url}/end`, { endedOn: today() }, 403);
    await fails(h.eva, "POST", `${url}/reopen`, {}, 403);
    await fails(h.carlos, "DELETE", url, {}, 403);
    expect(await ok(h.berta, "DELETE", url)).toEqual({ id: contract.id, deleted: true });
    expect(await reminders(contract.id)).toEqual([]);
    await fails(h.carlos, "GET", url, undefined, 404);
  });

  it("RF-MAN-46 y RF-NUC-82 (permisos): quien no puede leer contratos ni ve sus recordatorios, ni los marca, ni recibe el aviso", async () => {
    const home = await h.newHome();
    const contract = await create(home, { name: "Póliza reservada", renewalDate: day(8) });
    const [reminder] = await renewals(contract.id);
    const R = `/api/v1/households/${home.id}/reminders`;
    const seen = async (user: User) => (await ok<{ items: Array<{ id: string }> }>(user, "GET", R)).items.map((item) => item.id);
    expect(await seen(h.carlos)).toContain(reminder?.id);
    expect(await seen(h.eva)).not.toContain(reminder?.id);
    await fails(h.eva, "GET", `${R}/${reminder?.id}`, undefined, 404);
    await fails(h.eva, "POST", `${R}/${reminder?.id}/complete`, {}, 404);
    const agenda = await h.eva.send("GET", `/api/v1/households/${home.id}/calendar?from=${today()}&to=${day(30)}`);
    expect(agenda.status).toBe(200);
    expect(agenda.text).not.toContain("Póliza reservada");

    await scanReminders({ now: noon(day(1)) });
    const recipients = await integrationDb().selectFrom("core_notification").select("recipientMemberId").where("householdId", "=", home.id).where("refId", "=", contract.id).execute();
    expect(recipients.map((row) => row.recipientMemberId).sort()).toEqual([home.ana, home.berta, home.carlos].sort());

    // El titular pierde el permiso entre medias: avisa a quienes sí pueden, y lo ya avisado deja de verse.
    const mine = await create(home, { name: "Póliza de Carlos", renewalDate: day(8), holderMemberId: home.carlos });
    expect((await renewals(mine.id)).map((row) => row.assignees)).toEqual([[home.carlos]]);
    const unread = async () => (await ok<{ items: Array<{ id: string; hasUnreadNotifications: boolean }> }>(h.carlos, "GET", "/api/v1/households")).items.find((item) => item.id === home.id)?.hasUnreadNotifications;
    expect(await unread()).toBe(true);
    await integrationDb().updateTable("core_member").set({ role: "LIMITED" }).where("id", "=", home.carlos).execute();
    expect(await unread()).toBe(false);
    await scanReminders({ now: noon(day(1)) });
    const later = await integrationDb().selectFrom("core_notification").select("recipientMemberId").where("householdId", "=", home.id).where("refId", "=", mine.id).execute();
    expect(later.map((row) => row.recipientMemberId).sort()).toEqual([home.ana, home.berta].sort());
  });

  it("RF-MAN-45 (actividad): quien no puede leer contratos no encuentra en ella ni el nombre, ni el número, ni importes", async () => {
    const home = await h.newHome();
    const contract = await create(home, { name: "Eléctrica Secreta", contractNumber: "NUM-SECRETO", amountCents: 123_456, renewalDate: day(90), notes: "Nota secreta" });
    const url = home.M(`/contracts/${contract.id}`);
    await ok(h.carlos, "PATCH", url, { name: "Otra Secreta", contractNumber: "SECRETO-2", amountCents: 654_321, kind: "GAS", renewalDate: day(91) });
    await ok(h.carlos, "POST", `${url}/end`, { endedOn: today() });
    await ok(h.carlos, "POST", `${url}/reopen`);
    await ok(h.berta, "DELETE", url);
    const feed = `/api/v1/households/${home.id}/activity?limit=50`;
    const page = await ok<{ items: Array<{ event: string; summary: string; changes: unknown }> }>(h.carlos, "GET", `${feed}&module=maintenance`);
    const contracts = page.items.filter((item) => item.event.startsWith("maintenance.contract."));
    expect(contracts.map((item) => item.summary)).toEqual(["Se borró un contrato", "Se recuperó un contrato dado de baja", "Se dio de baja un contrato", "Se editó un contrato", "Se añadió un contrato"]);
    expect(contracts[3]?.changes).toEqual({ kind: { from: "ELECTRICITY", to: "GAS" }, renewalDate: { from: day(90), to: day(91) } });
    expect(withoutGenerated(JSON.stringify(page))).not.toMatch(/secret|123456|654321/i);
    // Marcar u omitir su recordatorio lo anota el núcleo, con el título: tampoco le llega.
    for (const action of ["complete", "skip"]) {
      const reminded = await create(home, { name: "Póliza Secreta", renewalDate: day(90) });
      const [reminder] = await renewals(reminded.id);
      await ok(h.ana, "POST", `/api/v1/households/${home.id}/reminders/${reminder?.id}/${action}`, {});
    }
    expect((await h.ana.send("GET", feed)).text).toContain("Póliza Secreta");
    const hers = await h.eva.send("GET", feed);
    expect(hers.status).toBe(200);
    expect(hers.text).not.toMatch(/secret|maintenance\.contract/i);
    // Guardar lo mismo no deja rastro.
    const same = await create(home, { kind: "ELECTRICITY", details: { tariff: "A", cups: CUPS } });
    const { length } = await h.activity(home, "maintenance.contract.updated");
    await ok(h.carlos, "PATCH", home.M(`/contracts/${same.id}`), { name: "Luz", details: { cups: CUPS, tariff: "A" } });
    expect(await h.activity(home, "maintenance.contract.updated")).toHaveLength(length);
  });

  it("RNF-NUC-01 (contratos): lo de otro hogar responde 404, igual que lo inventado", async () => {
    const [home, other] = [await h.newHome(), await h.newHome()];
    const foreign = await create(other, { renewalDate: day(90) });
    const bill = await ok<{ id: string }>(h.carlos, "POST", other.M(`/contracts/${foreign.id}/bills`), { issuedOn: today(), amountCents: 100 });
    const calls = (contractId: string, billId: string): Array<[string, string, unknown?]> => [
      ["GET", `/contracts/${contractId}`],
      ["PATCH", `/contracts/${contractId}`, { name: "X" }],
      ["POST", `/contracts/${contractId}/renew`, { currentRenewalDate: day(90) }],
      ["POST", `/contracts/${contractId}/end`, { endedOn: today() }],
      ["POST", `/contracts/${contractId}/reopen`, {}],
      ["DELETE", `/contracts/${contractId}`, {}],
      ["GET", `/contracts/${contractId}/bills`],
      ["POST", `/contracts/${contractId}/bills`, { issuedOn: today(), amountCents: 1 }],
      ["GET", `/bills/${billId}`],
      ["PATCH", `/bills/${billId}`, { notes: "X" }],
      ["DELETE", `/bills/${billId}`, {}],
    ];
    const invented = calls(createId(), createId());
    for (const [index, [method, rest, body]] of calls(foreign.id, bill.id).entries()) {
      const [real, fake] = [await h.ana.send(method, home.M(rest), body), await h.ana.send(method, home.M(invented[index]?.[1] ?? ""), body)];
      expect([real.status, real.json.code, real.json.message], `${method} ${rest}`).toEqual([404, fake.json.code, fake.json.message]);
      expect(fake.status).toBe(404);
    }
    await fails(h.ana, "POST", home.M("/contracts"), { kind: "GAS", name: "Gas", propertyId: other.propertyId }, 404);
    expect(await ok(h.carlos, "GET", other.M(`/contracts/${foreign.id}`))).toMatchObject({ name: "Luz", status: "ACTIVE", billCount: 1 });
  });

  it("RF-MAN-45 (agenda, apartado 8.6): el inicio de un contrato sale en la agenda solo a quien puede leer contratos", async () => {
    const home = await h.newHome();
    const past = await create(home, { name: "Fibra", startDate: day(-2) });
    const future = await create(home, { name: "Alarma", startDate: day(3) });
    type Agenda = { items: Array<{ id: string; title: string; done?: boolean; kind: string }>; errors: unknown[] };
    const agenda = (user: User) => ok<Agenda>(user, "GET", `/api/v1/households/${home.id}/calendar?from=${day(-5)}&to=${day(5)}`);
    const seen = await agenda(h.carlos);
    expect(seen.errors).toEqual([]);
    expect(seen.items.filter((item) => item.kind === "maintenance.contract.start")).toMatchObject([
      { id: `maintenance:contract:${past.id}:start`, title: "Empieza el contrato: Fibra", done: true },
      { id: `maintenance:contract:${future.id}:start`, title: "Empieza el contrato: Alarma" },
    ]);
    expect(seen.items.find((item) => item.title.endsWith("Alarma"))?.done ?? false).toBe(false);
    expect((await agenda(h.eva)).items).toEqual([]);
  });
});
