import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import type { List, ListItem } from "@fogarr/module-lists/domain/types";
import { tenantDb } from "@/core/db";
import { onReminderCompleted } from "@/modules/lists/server/on-reminder-completed";
import { createItem, createItems, updateItem } from "@/modules/lists/server/items.service";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, waitForLockWaiters } from "@/core/testing/integration";
import { H, type Person } from "./household.harness";
import { startListsServer, type Home, type ListsServer } from "./lists.harness";

// Tareas con fecha y su recordatorio (docs/spec/03-listas.md, RF-LIS-23) y avisos de asignación (RF-LIS-29)
// contra PostgreSQL REAL. Quién ve cada recordatorio, en `entity-visibility.int.test.ts`.

const day = (days: number) => addToPlainDate(todayIn("Europe/Madrid", new Date()), { days });
const MINUTE = 60_000;

describe.skipIf(!integrationDatabaseAvailable())("listas: tareas con fecha y asignaciones (PostgreSQL)", () => {
  let s: ListsServer;
  beforeAll(async () => {
    s = await startListsServer("fogarr_lists_dates");
  });
  afterAll(async () => {
    await s?.stop();
  });

  /** Los recordatorios de un elemento, del más antiguo al más nuevo. */
  const remindersOf = (itemId: string) => integrationDb().selectFrom("core_reminder").selectAll().where("refType", "=", "listItem").where("refId", "=", itemId).orderBy("createdAt").orderBy("id").execute();
  const assigneesOf = async (reminderId: string) => (await integrationDb().selectFrom("core_reminder_assignee").select("memberId").where("reminderId", "=", reminderId).execute()).map((row) => row.memberId);
  const statesOf = async (itemId: string) => (await remindersOf(itemId)).map((row) => row.status);
  const pendingOf = async (itemId: string) => (await remindersOf(itemId)).filter((row) => row.status === "PENDING");
  const itemRow = (itemId: string) => integrationDb().selectFrom("lists_item").selectAll().where("id", "=", itemId).executeTakeFirst();
  const revisionOf = async (listId: string) => (await integrationDb().selectFrom("lists_list").select("revision").where("id", "=", listId).executeTakeFirstOrThrow()).revision;
  const item = (at: Home, one: Pick<ListItem, "id" | "listId">, rest = "") => s.L(at, `/lists/${one.listId}/items/${one.id}${rest}`);
  const complete = (at: Home, user: Person, reminderId: string, verb = "complete") => user.send("POST", H(at.id, `/reminders/${reminderId}/${verb}`), {});

  async function dated(at: Home, body: Record<string, unknown> = {}, list: Record<string, unknown> = {}): Promise<{ list: List; task: ListItem }> {
    const created = await s.newList(at, s.ana, { name: "Recados", type: "TODO", ...list });
    return { list: created, task: await s.addItem(at, s.ana, created.id, { name: "Renovar el DNI", dueDate: day(3), ...body }) };
  }
  const pendingReminder = async (itemId: string) => {
    const rows = await pendingOf(itemId);
    expect(rows).toHaveLength(1);
    return rows[0] as (typeof rows)[number];
  };

  describe("RF-LIS-23: la fecha y su recordatorio", () => {
    it("RF-LIS-23 CA1: una tarea con fecha declara su recordatorio; cambiar nombre, fecha o asignado lo pone al día sin crear otro, y cambiar otra cosa no lo toca", async () => {
      const at = await s.home();
      const { task } = await dated(at);
      expect(task.dueDate).toBe(day(3));
      const first = await pendingReminder(task.id);
      expect(first).toMatchObject({ kind: "lists.todo", dedupeKey: `lists.item:${task.id}`, title: "Renovar el DNI", dueDate: day(3), refModule: "lists", createdByMemberId: at.ana });
      expect(await assigneesOf(first.id)).toEqual([]);

      await s.editItem(at, s.carlos, task, { note: "Llevar foto" });
      expect((await pendingReminder(task.id)).updatedAt).toEqual(first.updatedAt);
      await s.editItem(at, s.carlos, task, { name: "Renovar el pasaporte", dueDate: day(5), assignedToMemberId: at.mario });
      expect(await pendingReminder(task.id)).toMatchObject({ id: first.id, title: "Renovar el pasaporte", dueDate: day(5) });
      expect(await assigneesOf(first.id)).toEqual([at.mario]);
      await s.editItem(at, s.carlos, task, { assignedToMemberId: null });
      expect(await assigneesOf(first.id)).toEqual([]);
      expect(await statesOf(task.id)).toEqual(["PENDING"]);
    });

    it("RF-LIS-23: la fecha es solo de las listas TODO; fuera de rango o mal escrita se rechaza, y una pasada vale", async () => {
      const at = await s.home();
      const { list, task } = await dated(at, { dueDate: undefined });
      for (const type of ["SHOPPING", "PACKING", "WISHLIST", "GENERIC"]) {
        const other = await s.newList(at, s.ana, { name: type, type });
        expect((await s.ana.send("POST", s.L(at, `/lists/${other.id}/items`), { name: "Con fecha", dueDate: day(1) })).code, type).toBe("FIELD_NOT_ALLOWED_FOR_TYPE");
        const plain = await s.addItem(at, s.ana, other.id, { name: "Sin fecha", dueDate: null });
        expect((await s.ana.send("PATCH", item(at, plain), { dueDate: day(1) })).code, type).toBe("FIELD_NOT_ALLOWED_FOR_TYPE");
      }
      for (const dueDate of ["2026-02-30", "mañana", "1200-01-01"]) expect([400, 422], dueDate).toContain((await s.ana.send("PATCH", item(at, task), { dueDate })).status);
      expect(await remindersOf(task.id)).toEqual([]);
      const late = await s.addItem(at, s.ana, list.id, { name: "Atrasada", dueDate: day(-10) });
      expect(await pendingReminder(late.id)).toMatchObject({ dueDate: day(-10) });
    });

    it("RF-LIS-23, RF-LIS-07 CA5: repetir un alta con el mismo id compara también la fecha y no declara otro recordatorio", async () => {
      const at = await s.home();
      const { list } = await dated(at);
      const body = { id: createId(), name: "Pagar el seguro", dueDate: day(9) };
      const send = (extra: Record<string, unknown> = {}) => s.ana.send("POST", s.L(at, `/lists/${list.id}/items`), { ...body, ...extra });
      expect([(await send()).status, (await send()).status]).toEqual([201, 201]);
      expect(await statesOf(body.id)).toEqual(["PENDING"]);
      expect((await send({ dueDate: day(10) })).code).toBe("ID_CONFLICT");
    });

    it("RF-LIS-23 CA2: quitar la fecha, borrar el elemento, vaciar los marcados y borrar la lista cancelan; ponerla otra vez lo rehace", async () => {
      const at = await s.home();
      const { list, task } = await dated(at);
      await s.editItem(at, s.ana, task, { dueDate: null });
      expect(await statesOf(task.id)).toEqual(["CANCELLED"]);
      await s.editItem(at, s.ana, task, { dueDate: day(4) });
      expect(await pendingReminder(task.id)).toMatchObject({ dueDate: day(4) });
      await s.ok(s.ana.send("DELETE", item(at, task)));
      expect(await pendingOf(task.id)).toEqual([]);

      const [done, open] = [await s.addItem(at, s.ana, list.id, { name: "Hecha", dueDate: day(1) }), await s.addItem(at, s.ana, list.id, { name: "Abierta", dueDate: day(1) })];
      await s.check(at, s.ana, done);
      await s.ok(s.ana.send("POST", s.L(at, `/lists/${list.id}/clear-checked`)));
      expect([await statesOf(done.id), await statesOf(open.id)]).toEqual([["DONE"], ["PENDING"]]);
      await s.ok(s.ana.send("DELETE", s.L(at, `/lists/${list.id}`)));
      expect(await statesOf(open.id)).toEqual(["CANCELLED"]);
    });

    it("RF-LIS-23 CA2: marcarla lo da por hecho por quien la marca, también un LIMITED; desmarcarla vuelve a dejar uno pendiente con la misma fecha", async () => {
      const at = await s.home();
      const { list, task } = await dated(at);
      await s.check(at, s.eva, task);
      expect(await remindersOf(task.id)).toMatchObject([{ status: "DONE", completedByMemberId: at.eva }]);
      await s.check(at, s.ana, task);
      expect(await statesOf(task.id)).toEqual(["DONE"]);

      await s.ok(s.eva.send("POST", item(at, task, "/uncheck")));
      expect((await statesOf(task.id)).sort()).toEqual(["DONE", "PENDING"]);
      expect(await pendingReminder(task.id)).toMatchObject({ dueDate: day(3), dedupeKey: `lists.item:${task.id}` });

      // El eco de haberla marcado no la vuelve a marcar.
      await s.deliver(at, { times: 2 });
      expect((await itemRow(task.id))?.isChecked).toBe(false);

      await s.check(at, s.carlos, task);
      await s.ok(s.carlos.send("POST", s.L(at, `/lists/${list.id}/reset`)));
      expect(await pendingReminder(task.id)).toMatchObject({ dueDate: day(3) });
      // Una marcada a la que se le pone fecha no avisa de nada.
      const other = await s.addItem(at, s.ana, list.id, { name: "Ya hecha" });
      await s.check(at, s.ana, other);
      await s.editItem(at, s.ana, other, { dueDate: day(2) });
      expect(await remindersOf(other.id)).toEqual([]);
    });

    it("RF-LIS-23: omitir el recordatorio no marca la tarea, y cambiarle el nombre no lo resucita; cambiarle la fecha, sí", async () => {
      const at = await s.home();
      const { list, task } = await dated(at);
      expect((await complete(at, s.carlos, (await pendingReminder(task.id)).id, "skip")).status).toBe(200);
      await s.deliver(at);
      expect((await itemRow(task.id))?.isChecked).toBe(false);
      await s.editItem(at, s.ana, task, { name: "Renovar los papeles" });
      await s.restrict(at, s.ana, list.id, [at.carlos]);
      expect(await statesOf(task.id)).toEqual(["SKIPPED"]);
      await s.editItem(at, s.ana, task, { dueDate: day(8) });
      expect(await pendingReminder(task.id)).toMatchObject({ dueDate: day(8), title: "Renovar los papeles" });
    });

    it("RF-LIS-23: quitarle la fecha a una tarea hecha, desmarcarla y volver a ponerle la misma fecha deja un recordatorio pendiente", async () => {
      const at = await s.home();
      const { task } = await dated(at);
      await s.ana.send("POST", item(at, task, "/check"));
      await s.editItem(at, s.ana, task, { dueDate: null });
      await s.ana.send("POST", item(at, task, "/uncheck"));
      expect(await pendingOf(task.id)).toEqual([]);
      await s.editItem(at, s.ana, task, { dueDate: day(3) });
      expect(await pendingReminder(task.id)).toMatchObject({ dueDate: day(3) });
    });

    it("RF-LIS-26, RF-NUC-80: al dejar ver una lista a alguien más, su historial de recordatorios no enseña cómo se llamaban las tareas ni quién las hizo", async () => {
      for (const opening of [{ visibility: "HOUSEHOLD", sharedWithMemberIds: [] }, { visibility: "RESTRICTED", sharedWithMemberIds: ["mario"] }]) {
        const at = await s.home();
        const { list, task } = await dated(at, { name: "Anillo secreto" }, { visibility: "PRIVATE" });
        const skipped = await s.addItem(at, s.ana, list.id, { name: "Cena sorpresa", dueDate: day(4) });
        // Uno hecho y deshecho, otro hecho, y otro omitido; después cambian de nombre.
        for (const step of ["/check", "/uncheck", "/check"]) await s.ana.send("POST", item(at, task, step));
        expect((await complete(at, s.ana, (await pendingReminder(skipped.id)).id, "skip")).status).toBe(200);
        await s.editItem(at, s.ana, task, { name: "Recado" });
        await s.editItem(at, s.ana, skipped, { name: "Reserva" });
        const body = { ...opening, sharedWithMemberIds: opening.sharedWithMemberIds.map(() => at.mario) };
        expect((await s.ana.send("PATCH", s.L(at, `/lists/${list.id}`), body)).status).toBe(200);

        const seen = await s.mario.send("GET", H(at.id, "/reminders?status=CLOSED"));
        expect(seen.status).toBe(200);
        const text = JSON.stringify(seen);
        expect(text).toContain("Recado");
        expect(text).not.toContain("Anillo secreto");
        expect(text).not.toContain("Cena sorpresa");
        expect((await remindersOf(task.id)).map((row) => [row.title, row.status])).toEqual([["Recado", "DONE"]]);
        // Lo omitido sigue omitido.
        expect((await remindersOf(skipped.id)).map((row) => [row.title, row.status])).toEqual([["Reserva", "SKIPPED"]]);
      }
    });

    it("RF-LIS-23, RF-LIS-03 CA2: archivar cancela los recordatorios de la lista y restaurarla los rehace, salvo los de lo marcado", async () => {
      const at = await s.home();
      const { list, task } = await dated(at);
      const done = await s.addItem(at, s.ana, list.id, { name: "Hecha", dueDate: day(1) });
      await s.check(at, s.ana, done);
      const act = (verb: string) => s.ok(s.ana.send("POST", s.L(at, `/lists/${list.id}/${verb}`)));
      await act("archive");
      expect([await statesOf(task.id), await statesOf(done.id)]).toEqual([["CANCELLED"], ["DONE"]]);
      await act("restore");
      expect([await statesOf(task.id), await statesOf(done.id)]).toEqual([["PENDING"], ["DONE"]]);
    });

    it("RF-LIS-23 CA5, RF-LIS-15 CA2: al hacerla privada o compartirla con otras personas, lo pendiente de quien la pierde queda sin asignar, también en su recordatorio", async () => {
      const at = await s.home();
      const { list, task } = await dated(at, { assignedToMemberId: at.mario });
      const done = await s.addItem(at, s.ana, list.id, { name: "Hecha", assignedToMemberId: at.mario });
      await s.check(at, s.ana, done);
      await s.restrict(at, s.ana, list.id, [at.carlos]);
      expect([(await itemRow(task.id))?.assignedToMemberId, (await itemRow(done.id))?.assignedToMemberId]).toEqual([null, at.mario]);
      expect(await assigneesOf((await pendingReminder(task.id)).id)).toEqual([]);
      // Al desmarcarla tampoco vuelve a quien ya no la ve.
      await s.ok(s.ana.send("POST", item(at, done, "/uncheck")));
      expect((await itemRow(done.id))?.assignedToMemberId).toBeNull();

      await s.editItem(at, s.ana, task, { assignedToMemberId: at.carlos });
      expect(await assigneesOf((await pendingReminder(task.id)).id)).toEqual([at.carlos]);
      await s.share(at, s.ana, list.id, "PRIVATE");
      expect((await itemRow(task.id))?.assignedToMemberId).toBeNull();
      expect(await assigneesOf((await pendingReminder(task.id)).id)).toEqual([]);
    });

    it("RF-LIS-23, RF-LIS-15 CA5: la baja de quien la tenía asignada la deja sin asignar en la lista y en el recordatorio, que sigue pendiente", async () => {
      const at = await s.home();
      const { task } = await dated(at, { assignedToMemberId: at.mario });
      await s.ok(s.ana.send("DELETE", H(at.id, `/members/${at.mario}`)));
      await s.deliver(at, { times: 2 });
      expect((await itemRow(task.id))?.assignedToMemberId).toBeNull();
      expect(await assigneesOf((await pendingReminder(task.id)).id)).toEqual([]);
    });

    it("RF-LIS-23 (coste): cambiar quién ve una lista con 500 tareas con fecha, archivarla y restaurarla caben en una petición", { timeout: 60_000 }, async () => {
      const at = await s.home();
      const list = await s.newList(at, s.ana, { name: "Enorme", type: "TODO" });
      const ctx = await s.contextOf(at, s.ana);
      for (let batch = 0; batch < 10; batch += 1) await createItems(ctx, { listId: list.id, items: Array.from({ length: 50 }, (_, index) => ({ name: `Tarea ${batch}.${index}`, dueDate: day(index % 30) })) });
      const count = async () => Number((await integrationDb().selectFrom("core_reminder").select((eb) => eb.fn.countAll().as("n")).where("householdId", "=", at.id).where("status", "=", "PENDING").executeTakeFirstOrThrow()).n);
      expect(await count()).toBe(500);
      await s.restrict(at, s.ana, list.id, [at.carlos]);
      await s.ok(s.ana.send("POST", s.L(at, `/lists/${list.id}/archive`)));
      expect(await count()).toBe(0);
      await s.ok(s.ana.send("POST", s.L(at, `/lists/${list.id}/restore`)));
      expect(await count()).toBe(500);
    });
  });

  describe("RF-LIS-23 CA3: completarlo desde los recordatorios", () => {
    it("RF-LIS-23 CA3, RF-LIS-16 CA1: marca la tarea a nombre de quien lo completó, una sola vez aunque la entrega se repita", async () => {
      const at = await s.home();
      const { list, task } = await dated(at);
      const revision = await revisionOf(list.id);
      expect((await complete(at, s.carlos, (await pendingReminder(task.id)).id)).status).toBe(200);
      expect(await s.deliver(at, { times: 3 })).toBeGreaterThan(0);
      expect(await itemRow(task.id)).toMatchObject({ isChecked: true, checkedByMemberId: at.carlos });
      expect(await revisionOf(list.id)).toBe(revision + 1);
      expect(await statesOf(task.id)).toEqual(["DONE"]);
      expect((await s.snapshot(at, s.ana, list.id)).items[0]).toMatchObject({ isChecked: true, checkedByMemberId: at.carlos });
    });

    it("RF-LIS-23 CA3: una entrega atrasada no marca lo que se ha desmarcado, cambiado de fecha, archivado o borrado entretanto", async () => {
      const at = await s.home();
      const { task } = await dated(at);
      // Se completa, se marca por su cuenta en la lista y se desmarca, todo antes de la entrega.
      await complete(at, s.carlos, (await pendingReminder(task.id)).id);
      await s.check(at, s.ana, task);
      await s.ok(s.ana.send("POST", item(at, task, "/uncheck")));
      await s.deliver(at);
      expect((await itemRow(task.id))?.isChecked).toBe(false);

      const moved = await dated(at);
      await complete(at, s.carlos, (await pendingReminder(moved.task.id)).id);
      await s.editItem(at, s.ana, moved.task, { dueDate: day(20) });
      const archived = await dated(at);
      await complete(at, s.carlos, (await pendingReminder(archived.task.id)).id);
      await s.ok(s.ana.send("POST", s.L(at, `/lists/${archived.list.id}/archive`)));
      const removed = await dated(at);
      await complete(at, s.carlos, (await pendingReminder(removed.task.id)).id);
      await s.ok(s.ana.send("DELETE", item(at, removed.task)));
      await s.deliver(at, { times: 2 });
      expect([(await itemRow(moved.task.id))?.isChecked, (await itemRow(archived.task.id))?.isChecked, await itemRow(removed.task.id)]).toEqual([false, false, undefined]);
      expect(await pendingReminder(moved.task.id)).toMatchObject({ dueDate: day(20) });
    });

    it("RF-LIS-23 CA3, RF-LIS-26: si quien lo completó ya no ve la lista, queda marcada sin decir quién", async () => {
      const at = await s.home();
      const { list, task } = await dated(at);
      await complete(at, s.mario, (await pendingReminder(task.id)).id);
      await s.restrict(at, s.ana, list.id, [at.carlos]);
      await s.deliver(at);
      expect(await itemRow(task.id)).toMatchObject({ isChecked: true, checkedByMemberId: null });
    });

    it("RF-LIS-23 CA3: ignora los recordatorios de otra clase y los que ha cerrado un módulo", async () => {
      const at = await s.home();
      const { task } = await dated(at);
      const reminder = await pendingReminder(task.id);
      await integrationDb().updateTable("core_reminder").set({ status: "DONE", completedAt: new Date(), completedOn: day(0) }).where("id", "=", reminder.id).execute();
      const deliver = (payload: Record<string, unknown>) =>
        onReminderCompleted({
          id: createId(), event: "core.reminder.completed", householdId: at.id, actor: { kind: "user", memberId: at.ana }, occurredAt: new Date(), db: tenantDb(integrationDb(), at.id), now: new Date(),
          payload: { reminderId: reminder.id, ref: { moduleId: "lists", entityType: "listItem", entityId: task.id }, kind: "lists.todo", completedByMemberId: at.ana, origin: "USER", ...payload },
        });
      await deliver({ origin: "MODULE" });
      await deliver({ kind: "maintenance.task" });
      await deliver({ ref: undefined });
      expect((await itemRow(task.id))?.isChecked).toBe(false);
      await deliver({});
      expect((await itemRow(task.id))?.isChecked).toBe(true);
    });

    it("RF-LIS-23 CA2, CA3: marcarla en la lista y completarla en los recordatorios a la vez deja una tarea hecha y un recordatorio hecho", async () => {
      const at = await s.home();
      const { list } = await dated(at);
      for (let round = 0; round < 12; round += 1) {
        const task = await s.addItem(at, s.ana, list.id, { name: `Ronda ${round}`, dueDate: day(2) });
        const reminder = await pendingReminder(task.id);
        const [checked, completed] = await Promise.all([s.carlos.send("POST", item(at, task, "/check")), complete(at, s.dani, reminder.id)]);
        expect([checked.status, completed.status], `${checked.text} ${completed.text}`).toEqual([200, 200]);
        await s.deliver(at, { times: 2 });
        expect(await itemRow(task.id)).toMatchObject({ isChecked: true });
        expect(await statesOf(task.id)).toEqual(["DONE"]);
      }
    });

    it("RF-LIS-23 CA2, CA3: completarlo mientras otra persona desmarca no bloquea ninguna de las dos cosas y acaba coherente", async () => {
      const at = await s.home();
      const { list, task } = await dated(at);
      const reminder = await pendingReminder(task.id);
      // Las dos esperan la misma lista: la entrega atrasada y una edición de la fecha.
      await complete(at, s.carlos, reminder.id);
      const held = await holdInTransaction((trx) => trx.selectFrom("lists_list").select("id").where("id", "=", list.id).forUpdate().execute());
      const waiting: Array<Promise<unknown>> = [];
      try {
        waiting.push(s.editItem(at, s.ana, task, { dueDate: day(12) }));
        await waitForLockWaiters(1);
        waiting.push(s.deliver(at));
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      await Promise.all(waiting);
      const isChecked = (await itemRow(task.id))?.isChecked === true;
      expect(await pendingOf(task.id)).toHaveLength(isChecked ? 0 : 1);
    });
  });

  describe("RF-LIS-29: avisos de asignación", () => {
    const noticesOf = (at: Home, memberId: string) =>
      integrationDb().selectFrom("core_notification").selectAll().where("householdId", "=", at.id).where("type", "=", "lists.item.assigned").where("recipientMemberId", "=", memberId).orderBy("createdAt").execute();

    it("RF-LIS-29 CA1, CA3: asignar a otra persona le avisa, en su idioma y sin nombrar el elemento, y el aviso abre la lista", async () => {
      const at = await s.home();
      const { list, task } = await dated(at, { name: "Comprar el anillo de compromiso" });
      await s.editItem(at, s.ana, task, { assignedToMemberId: at.carlos });
      const reply = await s.carlos.send("GET", H(at.id, "/notifications"));
      const [notice] = reply.json["items"] as Array<Record<string, unknown>>;
      expect(notice).toMatchObject({ type: "lists.item.assigned", title: "Recados", body: "Ana te ha asignado elementos", path: `/h/${at.id}/lists/${list.id}` });
      expect(reply.text).not.toContain("anillo");
      expect(JSON.stringify(await noticesOf(at, at.carlos))).not.toContain("anillo");
      expect(await noticesOf(at, at.ana)).toEqual([]);
    });

    it("RF-LIS-29 CA1, CA2: uno por lista, autor y destinatario cada 10 minutos; ni a uno mismo, ni por altas sin asignar, ni por marcar, ni de lo ya hecho", async () => {
      const at = await s.home();
      const { list, task } = await dated(at);
      const other = await s.newList(at, s.ana, { name: "Otra lista" });
      // Junto al borde de una ventana de la clave: lo que cuenta es el tiempo entre avisos.
      const window = 10 * MINUTE;
      const start = Math.floor(Date.now() / window) * window + 9 * MINUTE;
      const assign = async (minutes: number, listId: string, user: Person = s.ana, assignee = at.carlos) =>
        createItem(await s.contextOf(at, user, new Date(start + minutes * MINUTE)), { listId, name: `A los ${minutes}`, assignedToMemberId: assignee });
      await assign(0, list.id);
      await assign(2, list.id);
      await assign(9, list.id);
      expect(await noticesOf(at, at.carlos)).toHaveLength(1);
      await updateItem(await s.contextOf(at, s.ana, new Date(start + 9.5 * MINUTE)), { listId: list.id, itemId: task.id, assignedToMemberId: at.carlos });
      expect(await noticesOf(at, at.carlos)).toHaveLength(1);
      await assign(3, other.id);
      await assign(3, list.id, s.dani);
      await assign(3, list.id, s.ana, at.mario);
      expect([(await noticesOf(at, at.carlos)).length, (await noticesOf(at, at.mario)).length]).toEqual([3, 1]);
      await assign(11, list.id);
      expect(await noticesOf(at, at.carlos)).toHaveLength(4);

      // Lo que no avisa.
      const own = await s.addItem(at, s.mario, other.id, { name: "Mía", assignedToMemberId: at.mario });
      await s.check(at, s.mario, own);
      const done = await s.addItem(at, s.ana, other.id, { name: "Hecha" });
      await s.check(at, s.ana, done);
      await s.editItem(at, s.ana, done, { assignedToMemberId: at.eva });
      expect([(await noticesOf(at, at.mario)).length, (await noticesOf(at, at.eva)).length]).toEqual([1, 0]);
    });

    it("RF-LIS-29 CA1: varias asignaciones a la vez en la misma lista dan un solo aviso, y a quien no tiene cuenta no se le avisa", async () => {
      const at = await s.home();
      const { list } = await dated(at);
      await Promise.all(Array.from({ length: 6 }, (_, index) => s.addItem(at, s.ana, list.id, { name: `A la vez ${index}`, assignedToMemberId: at.dani })));
      expect(await noticesOf(at, at.dani)).toHaveLength(1);
      const child = await s.join(at.id, null, "MEMBER", "Peque");
      expect((await s.addItem(at, s.ana, list.id, { name: "Ordenar los juguetes", assignedToMemberId: child })).assignedToMemberId).toBe(child);
      expect(await noticesOf(at, child)).toEqual([]);
    });
  });
});
