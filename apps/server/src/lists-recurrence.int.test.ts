import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { MAX_ITEMS_PER_LIST } from "@fogarr/module-lists/domain/types";
import type { Recurrence, RecurrenceInput, Template } from "@fogarr/module-lists/domain/types";
import { logger } from "@/core/kernel";
import { integrationDatabaseAvailable, integrationDb, seedReplicated } from "@/core/testing/integration";
import { archiveList, restoreList } from "@/modules/lists/server/lists.service";
import { runDueRecurrences, setRecurrence } from "@/modules/lists/server/recurrence.service";
import { H, type Person } from "./household.harness";
import { startListsServer, type Home, type ListsServer } from "./lists.harness";

// Listas recurrentes (docs/spec/03-listas.md, RF-LIS-22) contra PostgreSQL REAL. Se ejecuta el manejador
// del trabajo, a la hora que diga cada prueba. El cálculo de fechas, en `domain/recurrence.test.ts`.

/** Un instante de enero de 2030 en Madrid (UTC+1). El 7 es lunes. */
const madrid = (day: number, time: string) => new Date(`2030-01-${String(day).padStart(2, "0")}T${time}:00+01:00`);

describe.skipIf(!integrationDatabaseAvailable())("listas recurrentes (PostgreSQL)", () => {
  let s: ListsServer;
  beforeAll(async () => {
    s = await startListsServer("fogarr_lists_rec");
  });
  afterAll(async () => {
    await s?.stop();
  });

  const run = (now: Date) => runDueRecurrences(null, { id: createId(), attempt: 1, signal: new AbortController().signal, now });
  const DAILY: RecurrenceInput = { mode: "RESET", unit: "DAY", every: 1, anchorDate: "2030-01-01" };
  const save = async (at: Home, user: Person, listId: string, rule: RecurrenceInput, now = madrid(1, "05:00")): Promise<Recurrence> => {
    const { recurrence } = await setRecurrence(await s.contextOf(at, user, now), { listId, ...rule });
    if (!recurrence) throw new Error("sin regla");
    return recurrence;
  };
  const rule = (listId: string) => integrationDb().selectFrom("lists_recurrence").selectAll().where("listId", "=", listId).executeTakeFirstOrThrow();
  const R = (at: Home, listId: string) => s.L(at, `/lists/${listId}/recurrence`);
  const template = async (at: Home, names: string[], name = "Básicos") => (await s.ok<Template>(s.carlos.send("POST", s.L(at, "/templates"), { name, items: names.map((item) => ({ name: item })) }))).id;
  const checkedOf = async (at: Home, user: Person, listId: string) => (await s.snapshot(at, user, listId)).items.filter((item) => item.isChecked).map((item) => item.name);
  /** Una lista de tareas con todo marcado, que se repite cada día. */
  const chores = async (at: Home, user = s.carlos, body: Record<string, unknown> = {}) => {
    const list = await s.newList(at, user, { name: "Rutina", type: "TODO", ...body });
    for (const name of ["Barrer", "Fregar"]) await s.check(at, user, await s.addItem(at, user, list.id, { name }));
    await save(at, user, list.id, DAILY);
    return list;
  };

  /** Una lista de `user` en la que cabe un solo elemento más. */
  const almostFull = async (at: Home, user: Person, body: Record<string, unknown> = {}) => {
    const list = await s.newList(at, user, { name: "Llena", ...body });
    await seedReplicated([at.id], (trx) => trx.insertInto("lists_item").values(Array.from({ length: MAX_ITEMS_PER_LIST - 1 }, (_, index) => ({ id: createId(), householdId: at.id, listId: list.id, name: `Relleno ${index}`, sortOrder: index + 1 }))).execute());
    return list;
  };
  const fullNotices = (at: Home) =>
    integrationDb().selectFrom("core_notification").select(["recipientMemberId", "refId", "dedupeKey"]).where("householdId", "=", at.id).where("type", "=", "lists.recurrence.full").orderBy("createdAt").execute();

  describe("la regla", () => {
    it("RF-LIS-22 CA1: se fija, se lee y se quita; quitarla dos veces da lo mismo y sin regla es null", async () => {
      const at = await s.home();
      expect(await s.ok(s.eva.send("GET", R(at, at.shopping)))).toEqual({ recurrence: null });
      const body = { mode: "RESET", unit: "MONTH", every: 2, anchorDate: "2099-01-31" };
      const saved = await s.ok(s.carlos.send("PUT", R(at, at.shopping), body));
      expect(saved).toEqual({ recurrence: { ...body, templateId: null, nextRunDate: "2099-01-31", lastRunAt: null, isPaused: false } });
      expect(await s.ok(s.eva.send("GET", R(at, at.shopping)))).toEqual(saved);
      for (const wrong of [{ every: 0 }, { every: 53 }, { unit: "YEAR" }, { anchorDate: "2030-02-30" }]) expect((await s.carlos.send("PUT", R(at, at.shopping), { ...body, ...wrong })).status, JSON.stringify(wrong)).toBe(400);
      for (let time = 0; time < 2; time += 1) expect(await s.ok(s.mario.send("DELETE", R(at, at.shopping)))).toEqual({ recurrence: null });
      expect(await s.ok(s.eva.send("GET", R(at, at.shopping)))).toEqual({ recurrence: null });
    });

    it("RF-LIS-22 CA2, CA4: antes de las 06:00 cuenta hoy y después no; guardar lo mismo no mueve nada, pausar conserva la fecha y reanudar la recalcula", async () => {
      const at = await s.home();
      expect((await save(at, s.carlos, at.shopping, DAILY, madrid(7, "05:59"))).nextRunDate).toBe("2030-01-07");
      const before = await rule(at.shopping);
      expect((await save(at, s.mario, at.shopping, DAILY, madrid(9, "12:00"))).nextRunDate).toBe("2030-01-07");
      expect(await rule(at.shopping)).toEqual(before);
      expect(await save(at, s.carlos, at.shopping, { ...DAILY, isPaused: true }, madrid(9, "12:00"))).toMatchObject({ isPaused: true, nextRunDate: "2030-01-07" });
      expect(await save(at, s.carlos, at.shopping, DAILY, madrid(9, "06:00"))).toMatchObject({ isPaused: false, nextRunDate: "2030-01-10" });
      expect((await save(at, s.carlos, at.shopping, { ...DAILY, unit: "WEEK" }, madrid(9, "12:00"))).nextRunDate).toBe("2030-01-15");
      expect(await integrationDb().selectFrom("lists_recurrence").select("id").where("listId", "=", at.shopping).execute()).toHaveLength(1);
    });

    it("RF-LIS-22: añadir desde una plantilla exige una del hogar y del tipo de la lista; dos personas a la vez dejan una sola regla", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: "Tareas", type: "TODO" });
      const basics = await template(at, ["Pan"]);
      const put = (listId: string, templateId: string | null) => s.carlos.send("PUT", R(at, listId), { ...DAILY, mode: "APPEND_TEMPLATE", templateId });
      expect(await put(at.shopping, null)).toMatchObject({ status: 422, code: "VALIDATION_ERROR", json: { data: { field: "templateId" } } });
      expect(await put(at.shopping, createId())).toMatchObject({ status: 404, code: "TEMPLATE_NOT_FOUND" });
      expect(await put(list.id, basics)).toMatchObject({ status: 422, code: "TEMPLATE_TYPE_MISMATCH" });
      const replies = await Promise.all([put(at.shopping, basics), s.mario.send("PUT", R(at, at.shopping), DAILY), s.dani.send("PUT", R(at, at.shopping), { ...DAILY, every: 3 })]);
      expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200]);
      expect(await integrationDb().selectFrom("lists_recurrence").select("id").where("listId", "=", at.shopping).execute()).toHaveLength(1);
    });

    it("RF-LIS-22, RF-LIS-02: la de una lista que no se ve no existe, ni se nota al usar la misma plantilla; en una archivada no se cambia", async () => {
      const at = await s.home();
      const elsewhere = await s.home("Otra");
      const basics = await template(at, ["Pan"]);
      const secret = await s.newList(at, s.dani, { name: "Regalo sorpresa de Ana", visibility: "PRIVATE" });
      await save(at, s.dani, secret.id, { ...DAILY, mode: "APPEND_TEMPLATE", templateId: basics });
      for (const [method, body] of [["GET", undefined], ["PUT", DAILY], ["DELETE", undefined]] as const) {
        const hidden = await s.ana.send(method, R(at, secret.id), body);
        expect([hidden.status, hidden.code], method).toEqual([404, "LIST_NOT_FOUND"]);
        expect(hidden.text, method).toBe((await s.ana.send(method, R(at, createId()), body)).text);
        // La lista de un hogar no existe en otro, aunque sea de la misma persona.
        expect((await s.dani.send(method, R(elsewhere, secret.id), body)).text, method).toBe(hidden.text);
      }
      for (const reply of [await s.ana.send("GET", s.L(at, `/templates/${basics}`)), await s.ana.send("DELETE", s.L(at, `/templates/${basics}`))]) {
        expect(reply.status).toBe(200);
        expect(reply.text).not.toMatch(new RegExp(`Regalo sorpresa|${secret.id}`));
      }
      expect(await rule(secret.id)).toMatchObject({ isPaused: true, templateId: null });

      await s.ok(s.carlos.send("POST", s.L(at, `/lists/${at.shopping}/archive`)));
      for (const method of ["PUT", "DELETE"]) expect((await s.carlos.send(method, R(at, at.shopping), DAILY)).code, method).toBe("LIST_ARCHIVED");
      expect(await s.ok(s.carlos.send("GET", R(at, at.shopping)))).toEqual({ recurrence: null });
    });
  });

  describe("el trabajo", () => {
    it("RF-LIS-22 CA2, CA6: a las 06:00 del hogar desmarca todo, conserva a quién le toca (menos a quien ya no está) y lo anota; antes, nada", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: "Rutina", type: "TODO" });
      const [sweep, mop] = [await s.addItem(at, s.carlos, list.id, { name: "Barrer", assignedToMemberId: at.mario }), await s.addItem(at, s.carlos, list.id, { name: "Fregar", assignedToMemberId: at.eva })];
      for (const item of [sweep, mop]) await s.check(at, s.carlos, item);
      await s.addItem(at, s.carlos, list.id, { name: "Pendiente" });
      await save(at, s.carlos, list.id, DAILY, madrid(6, "12:00"));
      await integrationDb().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", at.eva).execute();
      const before = await s.snapshot(at, s.carlos, list.id);

      await run(madrid(7, "05:59"));
      expect(await s.snapshot(at, s.carlos, list.id)).toEqual(before);
      await run(madrid(7, "06:00"));
      const after = await s.snapshot(at, s.carlos, list.id);
      expect(after.items.map((item) => [item.name, item.isChecked, item.checkedByMemberId, item.assignedToMemberId])).toEqual([
        ["Barrer", false, null, at.mario],
        ["Fregar", false, null, null],
        ["Pendiente", false, null, null],
      ]);
      expect(after.revision).toBe(before.revision + 1);
      expect(await rule(list.id)).toMatchObject({ nextRunDate: "2030-01-08", lastRunAt: madrid(7, "06:00") });
      const [entry, ...others] = await s.activity(at.id, "lists.recurrence.executed");
      expect(others).toEqual([]);
      expect(entry).toMatchObject({ actorKind: "system", actorMemberId: null, summaryKey: "lists.activity.recurrence.executed", summaryParams: { name: "Rutina", count: 2 } });

      // Otra vez el mismo día, nada; al siguiente, sin nada marcado, ni sube la revisión ni lo cuenta.
      await run(madrid(7, "06:15"));
      await run(madrid(8, "06:00"));
      expect((await s.snapshot(at, s.carlos, list.id)).revision).toBe(after.revision);
      expect((await rule(list.id)).nextRunDate).toBe("2030-01-09");
      expect(await s.activity(at.id, "lists.recurrence.executed")).toHaveLength(1);
    });

    it("RF-LIS-22 CA2: la hora es la de cada hogar", async () => {
      const [madridHome, tokyo] = [await s.home(), await s.home("Tokio")];
      await integrationDb().updateTable("core_household").set({ timezone: "Asia/Tokyo" }).where("id", "=", tokyo.id).execute();
      const lists = [await chores(madridHome), await chores(tokyo)] as const;
      for (const { id } of lists) await integrationDb().updateTable("lists_recurrence").set({ nextRunDate: "2030-01-07" }).where("listId", "=", id).execute();
      // Las 06:00 del día 7 en Tokio son las 22:00 del 6 en Madrid.
      await run(madrid(6, "22:00"));
      expect([(await rule(lists[0].id)).nextRunDate, (await rule(lists[1].id)).nextRunDate]).toEqual(["2030-01-07", "2030-01-08"]);
      expect(await checkedOf(madridHome, s.carlos, lists[0].id)).toHaveLength(2);
      expect(await checkedOf(tokyo, s.carlos, lists[1].id)).toEqual([]);
    });

    it("RF-LIS-22 CA3: tras una parada larga se ejecuta una sola vez y salta a la siguiente fecha; una mensual del 31 vuelve al 31", async () => {
      const at = await s.home();
      const daily = await chores(at);
      const monthly = await chores(at, s.carlos, { name: "Fin de mes" });
      await save(at, s.carlos, monthly.id, { mode: "RESET", unit: "MONTH", every: 1, anchorDate: "2030-01-31" });
      await run(new Date("2030-02-28T07:00:00Z"));
      expect([(await rule(daily.id)).nextRunDate, (await rule(monthly.id)).nextRunDate]).toEqual(["2030-03-01", "2030-03-31"]);
      expect((await s.activity(at.id, "lists.recurrence.executed")).map((row) => (row.summaryParams as { name: string }).name).sort()).toEqual(["Fin de mes", "Rutina"]);
    });

    it("RF-LIS-22 CA2: dos ejecuciones a la vez repiten la lista una sola vez", async () => {
      const at = await s.home();
      const list = await chores(at);
      const basics = await template(at, ["Pan", "Leche"]);
      await save(at, s.carlos, at.shopping, { ...DAILY, mode: "APPEND_TEMPLATE", templateId: basics });
      const before = await s.snapshot(at, s.carlos, list.id);
      await Promise.all([run(madrid(7, "06:00")), run(madrid(7, "06:00")), run(madrid(7, "06:00"))]);
      expect((await s.snapshot(at, s.carlos, list.id)).revision).toBe(before.revision + 1);
      expect((await s.snapshot(at, s.carlos, at.shopping)).items.map((item) => item.name)).toEqual(["Pan", "Leche"]);
      expect(await s.activity(at.id, "lists.recurrence.executed")).toHaveLength(2);
      expect([(await rule(list.id)).nextRunDate, (await rule(at.shopping)).nextRunDate]).toEqual(["2030-01-08", "2030-01-08"]);
    });

    it("RF-LIS-22 CA5: si borran la plantilla mientras se ejecuta, o la añade entera o no añade nada, y la regla queda en pausa", async () => {
      const at = await s.home();
      for (let round = 0; round < 8; round += 1) {
        const list = await s.newList(at, s.carlos, { name: `Lista ${round}` });
        const basics = await template(at, ["Pan", "Leche"]);
        await save(at, s.carlos, list.id, { ...DAILY, mode: "APPEND_TEMPLATE", templateId: basics });
        const [deleted] = await Promise.all([s.mario.send("DELETE", s.L(at, `/templates/${basics}`)), run(madrid(7, "06:00"))]);
        expect(deleted.status, deleted.text).toBe(200);
        const after = await rule(list.id);
        expect(after).toMatchObject({ isPaused: true, templateId: null });
        // Ni a medias, ni con la fecha movida sin haber añadido nada.
        expect([(await s.snapshot(at, s.carlos, list.id)).items.length, after.nextRunDate]).toEqual(after.lastRunAt ? [2, "2030-01-08"] : [0, "2030-01-01"]);
      }
    });

    it("RF-LIS-22: con plantilla añade solo lo que no esté pendiente, sin autor; si no cabe, no añade nada y pasa a la fecha siguiente", async () => {
      const at = await s.home();
      const basics = await template(at, ["Pan", "Leche"]);
      const rule1 = { ...DAILY, mode: "APPEND_TEMPLATE" as const, templateId: basics };
      await s.addItem(at, s.carlos, at.shopping, { name: "pan" });
      await save(at, s.carlos, at.shopping, rule1);
      const full = await almostFull(at, s.carlos);
      await save(at, s.carlos, full.id, rule1);
      const before = await s.snapshot(at, s.carlos, full.id);

      await run(madrid(7, "06:00"));
      expect((await s.snapshot(at, s.carlos, at.shopping)).items.map((item) => [item.name, item.createdByMemberId])).toEqual([["pan", at.carlos], ["Leche", null]]);
      expect(await s.snapshot(at, s.carlos, full.id)).toEqual(before);
      expect(await rule(full.id)).toMatchObject({ nextRunDate: "2030-01-08", lastRunAt: null });
      expect((await s.activity(at.id, "lists.recurrence.executed")).map((row) => row.summaryParams)).toEqual([{ name: "Compra", count: 1 }]);
      expect(await s.history(at)).toHaveLength(1);
    });

    it("RF-LIS-22 CA7: si no cabe, avisa a quien puso la repetición, una vez por fecha aunque se ejecute dos veces a la vez; con sitio, ya no", async () => {
      const at = await s.home();
      const list = await almostFull(at, s.dani);
      await save(at, s.carlos, list.id, { ...DAILY, mode: "APPEND_TEMPLATE", templateId: await template(at, ["Pan", "Leche"], "Básicos del mes") });
      await Promise.all([run(madrid(7, "06:00")), run(madrid(7, "06:00"))]);
      await run(madrid(7, "06:15"));
      const notice = (date: string) => ({ recipientMemberId: at.carlos, refId: list.id, dedupeKey: `lists:list:${list.id}:full:${date}` });
      expect(await fullNotices(at)).toEqual([notice("2030-01-01")]);
      const inbox = (await s.carlos.send("GET", H(at.id, "/notifications"))).json["items"] as unknown[];
      expect(inbox[0]).toMatchObject({
        type: "lists.recurrence.full",
        title: "Llena",
        body: "La lista está llena y no ha cabido la plantilla «Básicos del mes», así que esta vez no se ha añadido nada. Haz sitio para la próxima.",
        path: `/h/${at.id}/lists/${list.id}`,
      });
      await run(madrid(8, "06:00"));
      expect(await fullNotices(at)).toEqual([notice("2030-01-01"), notice("2030-01-08")]);

      const [filler] = (await s.snapshot(at, s.dani, list.id)).items;
      await s.ok(s.dani.send("DELETE", s.L(at, `/lists/${list.id}/items/${filler?.id}`)));
      await run(madrid(9, "06:00"));
      expect((await s.snapshot(at, s.dani, list.id)).items).toHaveLength(MAX_ITEMS_PER_LIST);
      expect(await fullNotices(at)).toHaveLength(2);
    });

    it("RF-LIS-22 CA7, RF-LIS-26: si quien la puso ya no está o no ve la lista, a quien la creó; y si tampoco, a nadie más: queda en el registro", async () => {
      const at = await s.home();
      const templateId = await template(at, ["Pan", "Leche"]);
      const append = { ...DAILY, mode: "APPEND_TEMPLATE" as const, templateId };
      const unseen = await almostFull(at, s.dani, { visibility: "RESTRICTED", sharedWithMemberIds: [at.carlos] });
      await save(at, s.carlos, unseen.id, append);
      await s.ok(s.setMembers(at, s.dani, unseen.id, [at.eva]));
      const left = await almostFull(at, s.dani);
      const orphan = await almostFull(at, s.mario, { visibility: "RESTRICTED", sharedWithMemberIds: [at.dani, at.eva] });
      for (const listId of [left.id, orphan.id]) await save(at, s.mario, listId, append);
      await s.ok(s.ana.send("DELETE", H(at.id, `/members/${at.mario}`)));
      await s.deliver(at);

      const warn = vi.spyOn(logger, "warn");
      await run(madrid(7, "06:00"));
      const logged = warn.mock.calls.filter(([context]) => (context as { householdId?: string }).householdId === at.id);
      warn.mockRestore();
      expect((await fullNotices(at)).map((row) => [row.refId, row.recipientMemberId]).sort()).toEqual([[unseen.id, at.dani], [left.id, at.dani]].sort());
      expect(logged).toEqual([[{ householdId: at.id, listId: orphan.id }, expect.any(String)]]);
      expect(await rule(orphan.id)).toMatchObject({ nextRunDate: "2030-01-08", lastRunAt: null });
    });

    it("RF-LIS-22 CA4: en pausa, con la lista o el hogar archivados, a la espera de borrarse o con el módulo desactivado no se ejecuta; «Saldando cuentas», sí", async () => {
      const homes = { paused: await s.home("Pausa"), list: await s.home("Lista"), archived: await s.home("Archivado"), closing: await s.home("Cierre"), off: await s.home("Apagado"), settling: await s.home("Saldando") };
      const lists = new Map<Home, string>();
      for (const at of Object.values(homes)) lists.set(at, (await chores(at)).id);
      const listOf = (at: Home) => lists.get(at) ?? "";
      await save(homes.paused, s.carlos, listOf(homes.paused), { ...DAILY, isPaused: true });
      await s.ok(s.carlos.send("POST", s.L(homes.list, `/lists/${listOf(homes.list)}/archive`)));
      const set = (at: Home, values: Record<string, unknown>) => integrationDb().updateTable("core_household").set(values).where("id", "=", at.id).execute();
      await set(homes.archived, { status: "ARCHIVED" });
      await set(homes.settling, { status: "SETTLING" });
      await set(homes.closing, { removalRequestedAt: new Date(), removalDueAt: new Date(Date.now() + 7 * 86_400_000) });
      await s.ok(s.ana.send("PUT", H(homes.off.id, "/modules/lists"), { enabled: false }));

      const state = async (at: Home) => ({
        rule: await rule(listOf(at)),
        items: await integrationDb().selectFrom("lists_item").selectAll().where("listId", "=", listOf(at)).orderBy("id").execute(),
      });
      const still = [homes.paused, homes.list, homes.archived, homes.closing, homes.off];
      const before = await Promise.all(still.map(state));
      await run(madrid(7, "06:00"));
      expect(await Promise.all(still.map(state))).toEqual(before);
      expect((await state(homes.settling)).items.map((item) => item.isChecked)).toEqual([false, false]);
    });

    it("RF-LIS-22 CA4: al restaurar una lista, lo que tocó mientras estaba archivada no se ejecuta de golpe", async () => {
      const at = await s.home();
      const list = await chores(at);
      await archiveList(await s.contextOf(at, s.carlos, madrid(2, "05:00")), { listId: list.id });
      await run(madrid(9, "06:00"));
      await restoreList(await s.contextOf(at, s.carlos, madrid(10, "12:00")), { listId: list.id });
      expect((await rule(list.id)).nextRunDate).toBe("2030-01-11");
      await run(madrid(10, "12:15"));
      expect(await checkedOf(at, s.carlos, list.id)).toHaveLength(2);
      await run(madrid(11, "06:00"));
      expect(await checkedOf(at, s.carlos, list.id)).toEqual([]);
    });

    it("RF-LIS-22: una lista que falla deshace lo suyo y se reintenta, sin impedir las demás", async () => {
      const at = await s.home();
      const [broken, fine] = [await chores(at, s.carlos, { name: "Falla" }), await chores(at, s.carlos, { name: "Va bien" })];
      // Con la revisión en el máximo de la columna, la transacción falla después de reclamar y desmarcar.
      const setRevision = (revision: number) => seedReplicated([at.id], (trx) => trx.updateTable("lists_list").set({ revision }).where("id", "=", broken.id).execute());
      await setRevision(2_147_483_647);
      await run(madrid(7, "06:00"));
      expect(await checkedOf(at, s.carlos, fine.id)).toEqual([]);
      expect(await checkedOf(at, s.carlos, broken.id)).toHaveLength(2);
      expect((await rule(broken.id)).nextRunDate).toBe("2030-01-01");
      await setRevision(1);
      await run(madrid(7, "06:15"));
      expect(await checkedOf(at, s.carlos, broken.id)).toEqual([]);
      expect((await rule(broken.id)).nextRunDate).toBe("2030-01-08");
    });

    it("RF-LIS-22, RF-LIS-02, RF-LIS-26: una lista que no ve todo el hogar se repite igual, sin dejar rastro en la actividad", async () => {
      const at = await s.home();
      const secret = await chores(at, s.dani, { name: "Regalo sorpresa de Ana", visibility: "PRIVATE" });
      const some = await chores(at, s.dani, { name: "Escapada con Mario", visibility: "RESTRICTED", sharedWithMemberIds: [at.mario] });
      await run(madrid(7, "06:00"));
      expect(await checkedOf(at, s.dani, secret.id)).toEqual([]);
      expect(await checkedOf(at, s.mario, some.id)).toEqual([]);
      expect(await s.activity(at.id, "lists.recurrence.executed")).toEqual([]);
      const activity = await s.ana.send("GET", H(at.id, "/activity"));
      expect(activity.status).toBe(200);
      expect(activity.text).not.toMatch(/Regalo sorpresa|Escapada con Mario/);
    });

    it("RF-LIS-22 CA6, RF-LIS-26: lo marcado que tenía quien ya no ve la lista vuelve sin asignar", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: "Reforma", type: "TODO", visibility: "RESTRICTED", sharedWithMemberIds: [at.mario, at.dani] });
      for (const memberId of [at.mario, at.dani]) await s.check(at, s.carlos, await s.addItem(at, s.carlos, list.id, { name: "Medir", assignedToMemberId: memberId }));
      await save(at, s.carlos, list.id, DAILY);
      await s.ok(s.carlos.send("PUT", s.L(at, `/lists/${list.id}/members`), { memberIds: [at.dani] }));
      await run(madrid(7, "06:00"));
      expect((await s.snapshot(at, s.carlos, list.id)).items.map((item) => [item.isChecked, item.assignedToMemberId])).toEqual([[false, null], [false, at.dani]]);
    });

    it("RF-LIS-22, RF-LIS-23: al desmarcarla, una tarea con fecha vuelve a tener su recordatorio pendiente", async () => {
      const at = await s.home();
      const list = await s.newList(at, s.carlos, { name: "Papeleo", type: "TODO" });
      const task = await s.addItem(at, s.carlos, list.id, { name: "Pagar el seguro", dueDate: "2099-05-01" });
      const statuses = async () => (await integrationDb().selectFrom("core_reminder").select("status").where("refId", "=", task.id).orderBy("createdAt").execute()).map((row) => row.status);
      await s.check(at, s.carlos, task);
      expect(await statuses()).not.toContain("PENDING");
      await save(at, s.carlos, list.id, DAILY);
      await run(madrid(7, "06:00"));
      expect((await statuses()).filter((status) => status === "PENDING")).toHaveLength(1);
    });
  });
});
