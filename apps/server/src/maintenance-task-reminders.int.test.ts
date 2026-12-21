import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { onMemberLeft } from "@/modules/maintenance/server/member-events";
import { reconcileHousehold, reconcileReminders } from "@/modules/maintenance/server/reconcile.job";
import { completeTask } from "@/modules/maintenance/server/task-occurrences.service";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { scanReminders } from "@/core/reminders";
import { startTasksHarness, type Home, type Reply, type TasksHarness, type User } from "./maintenance-tasks.harness";

// Los recordatorios de las tareas de Mantenimiento, de extremo a extremo y contra PostgreSQL REAL:
// marcarlas desde el núcleo, la baja de un miembro y el trabajo de reconciliación
// (docs/spec/06-mantenimiento.md, apartados 8.3, 8.4 y 9.3; RF-MAN-18, 20, 21, 30 y 31).

const today = todayIn("Europe/Madrid", new Date());
const day = (days: number): PlainDate => addToPlainDate(today, { days });
const yearly = { unit: "YEAR", every: 1, anchor: "DUE" } as const;

describe.skipIf(!integrationDatabaseAvailable())("mantenimiento: recordatorios de las tareas (PostgreSQL)", () => {
  let h: TasksHarness;
  let home: Home;

  beforeAll(async () => {
    h = await startTasksHarness("fogarr_man_taskrem");
  });
  afterAll(async () => h?.stop());
  beforeEach(async () => {
    home = await h.newHome();
  });

  const ok = (reply: Reply, status = 200) => {
    expect(reply.status, reply.text).toBe(status);
    return reply.json;
  };
  const create = async (body: Record<string, unknown> = {}) => ok(await h.ana.send("POST", home.M("/tasks"), { title: "Purgar", dueDate: day(3), recurrence: yearly, ...body }), 201);
  const turns = () => ({ assigneeMode: "ROTATION", rotationMemberIds: [home.ana, home.berta, home.carlos] });
  const complete = (user: User, id: string, occurrenceSeq: number) => user.send("POST", home.M(`/tasks/${id}/complete`), { occurrenceSeq });
  const pending = async (taskId: string) => (await h.reminders(taskId)).filter((row) => row.status === "PENDING");
  /** Marcar desde la pantalla de recordatorios del núcleo. */
  const mark = async (user: User, taskId: string, action: "complete" | "skip", body: Record<string, unknown> = {}) =>
    ok(await user.send("POST", `/api/v1/households/${home.id}/reminders/${(await pending(taskId))[0]?.id}/${action}`, body));
  const reconcile = () => reconcileReminders({}, { id: "prueba", now: new Date(), signal: new AbortController().signal } as Parameters<typeof reconcileReminders>[1]);
  const reminderIds = async (taskId: string) => (await h.reminders(taskId)).map((row) => [row.id, row.status, row.updatedAt.getTime()]);

  // ------------------------------------------------------------------ Desde el núcleo

  it("RF-MAN-20 (b) y RF-MAN-30 (b): completar desde el núcleo deja la misma intervención y la misma siguiente, y el turno avanza una vez", async () => {
    const task = await create(turns());
    await mark(h.berta, task.id, "complete", { completedOn: day(-2) });
    expect(await h.turnOf(task.id)).toBe(home.berta);
    expect((await h.taskRow(task.id)).occurrenceSeq).toBe(0);
    await h.deliver(home);
    expect(await h.interventions(task.id)).toMatchObject([{ kind: "TASK_COMPLETION", taskOccurrenceSeq: 0, performedOn: day(-2), performedByMemberId: home.berta, createdByMemberId: home.berta }]);
    expect(await h.taskRow(task.id)).toMatchObject({ occurrenceSeq: 1, nextDueDate: addToPlainDate(day(3), { years: 1 }), lastCompletedOn: day(-2) });
    expect(await pending(task.id)).toMatchObject([{ seq: 1, assignees: [home.berta] }]);
    expect(await h.turnOf(task.id)).toBe(home.berta);
    expect(await h.activity(home, "maintenance.task.completed")).toMatchObject([{ actorMemberId: home.berta }]);
    // Reintentar desde el módulo lo que ella ya marcó en el núcleo es lo mismo.
    expect((await h.berta.send("POST", home.M(`/tasks/${task.id}/complete`), { occurrenceSeq: 0, performedOn: day(-2) })).status).toBe(200);
  });

  it("RF-MAN-21 (a): omitir desde el núcleo salta la ocurrencia sin intervención", async () => {
    const task = await create(turns());
    await mark(h.eva, task.id, "skip");
    await h.deliver(home);
    expect(await h.interventions(task.id)).toHaveLength(0);
    expect(await h.taskRow(task.id)).toMatchObject({ occurrenceSeq: 1, lastCompletedOn: null });
    expect(await h.activity(home, "maintenance.task.skipped")).toHaveLength(1);
    expect(await h.turnOf(task.id)).toBe(home.berta);
  });

  it("RF-MAN-20 (c): una entrega repetida, a la vez o fuera de orden, no cierra nada más", async () => {
    const task = await create(turns());
    await mark(h.ana, task.id, "complete");
    const [first] = await h.outbox(home);
    if (!first) throw new Error("sin evento");
    await Promise.all([h.deliverRow(home, first), h.deliverRow(home, first), h.deliverRow(home, first)]);
    expect((await h.taskRow(task.id)).occurrenceSeq).toBe(1);
    await mark(h.berta, task.id, "skip");
    const second = (await h.outbox(home)).find((row) => row.event === "core.reminder.skipped");
    if (!second) throw new Error("sin segundo evento");
    await h.deliverRow(home, second);
    await h.deliverRow(home, first);
    await h.deliverRow(home, second);
    expect(await h.taskRow(task.id)).toMatchObject({ occurrenceSeq: 2 });
    expect(await h.interventions(task.id)).toHaveLength(1);
    expect(await pending(task.id)).toHaveLength(1);
    expect(await h.turnOf(task.id)).toBe(home.carlos);
  });

  it("RF-MAN-20 (c) y RF-MAN-30 (b): completada en el módulo y en el núcleo a la vez, el turno avanza una vez y el eco no hace nada", async () => {
    const task = await create(turns());
    // El núcleo la marca; antes de que llegue el evento, otra persona la completa en el módulo.
    await mark(h.berta, task.id, "complete");
    ok(await complete(h.ana, task.id, 0));
    await h.deliver(home);
    expect(await h.interventions(task.id)).toHaveLength(1);
    expect(await h.taskRow(task.id)).toMatchObject({ occurrenceSeq: 1 });
    expect(await h.turnOf(task.id)).toBe(home.berta);

    // De verdad a la vez, varias vueltas: gane quien gane, una de cada.
    for (let seq = 1; seq <= 4; seq += 1) {
      const [current] = await pending(task.id);
      const replies = await Promise.all([
        complete(h.ana, task.id, seq),
        h.carlos.send("POST", `/api/v1/households/${home.id}/reminders/${current?.id}/complete`, {}),
      ]);
      expect(replies.every((reply) => reply.status < 500), replies.map((reply) => reply.text).join("\n")).toBe(true);
      await h.deliver(home);
      expect((await h.taskRow(task.id)).occurrenceSeq).toBe(seq + 1);
      expect(await h.interventions(task.id)).toHaveLength(seq + 1);
      expect(await h.turnOf(task.id)).toBe([home.ana, home.berta, home.carlos][(seq + 1) % 3]);
      expect(await pending(task.id)).toHaveLength(1);
    }
  });

  it("RF-MAN-20 (f): omitida en el núcleo con el evento por llegar, completarla en el módulo responde 409 y no deja nada a medias", async () => {
    const task = await create();
    await mark(h.berta, task.id, "skip");
    expect((await complete(h.ana, task.id, 0)).json).toMatchObject({ code: "OCCURRENCE_ALREADY_CLOSED", data: { outcome: "SKIPPED" } });
    expect(await h.interventions(task.id)).toHaveLength(0);
    expect((await h.taskRow(task.id)).occurrenceSeq).toBe(0);
    await h.deliver(home);
    expect((await h.taskRow(task.id)).occurrenceSeq).toBe(1);
  });

  it("RF-MAN-21 (c): pausar una que el núcleo acaba de completar anota antes esa vez y no la pierde", async () => {
    const task = await create();
    await mark(h.berta, task.id, "complete");
    expect((await h.ana.send("POST", home.M(`/tasks/${task.id}/reschedule`), { dueDate: day(9) })).json.code).toBe("TASK_NOT_ACTIVE");
    expect(ok(await h.ana.send("POST", home.M(`/tasks/${task.id}/pause`)))).toMatchObject({ status: "PAUSED", occurrenceSeq: 1, lastCompletedOn: today });
    await h.deliver(home);
    expect(await h.interventions(task.id)).toMatchObject([{ performedByMemberId: home.berta }]);
    expect(await pending(task.id)).toHaveLength(0);
  });

  it("RF-MAN-18 (recordatorio de otra entidad): marcar uno que no es de una tarea no toca Mantenimiento", async () => {
    const task = await create();
    const reminder = ok(await h.ana.send("POST", `/api/v1/households/${home.id}/reminders`, { title: "Manual", dueDate: day(1) }), 201);
    ok(await h.ana.send("POST", `/api/v1/households/${home.id}/reminders/${reminder.id}/complete`, {}));
    await h.deliver(home);
    expect((await h.taskRow(task.id)).occurrenceSeq).toBe(0);
  });

  // ------------------------------------------------------------------ Baja de un miembro

  it("RF-MAN-31 (a, b, c): quien se va deja sus tareas; la que se queda sin nadie pasa a «cualquiera» y se avisa una vez a OWNER y ADMIN", async () => {
    const alone = await create({ title: "Solo Carlos", assigneeMemberIds: [home.carlos] });
    const shared = await create({ title: "Dos", assigneeMemberIds: [home.carlos, home.berta] });
    const turn = await create({ title: "Turnos", assigneeMode: "ROTATION", rotationMemberIds: [home.carlos, home.eva] });
    ok(await complete(h.carlos, alone.id, 0));
    ok(await h.ana.send("DELETE", `/api/v1/households/${home.id}/members/${home.carlos}`));

    // Entre la baja y la entrega del evento, la tarea se sigue pudiendo completar.
    ok(await complete(h.ana, shared.id, 0));
    const events = (await h.outbox(home)).filter((row) => row.event === "core.member.left");
    expect(events).toHaveLength(1);
    for (const row of [...events, ...events]) await h.deliverRow(home, row);

    expect(await h.taskRow(alone.id)).toMatchObject({ assigneeMode: "ANYONE", status: "ACTIVE" });
    expect(ok(await h.ana.send("GET", home.M(`/tasks/${shared.id}`)))).toMatchObject({ assigneeMode: "FIXED", assigneeMemberIds: [home.berta] });
    expect((await pending(shared.id))[0]?.assignees).toEqual([home.berta]);
    expect((await pending(alone.id))[0]?.assignees).toEqual([]);
    expect(ok(await h.ana.send("GET", home.M(`/tasks/${turn.id}`)))).toMatchObject({ rotationMemberIds: [home.eva], assigneeMemberIds: [home.eva] });
    const notices = await h.notices(home, "maintenance.task.unassigned");
    expect(notices.map((row) => row.recipientMemberId).sort()).toEqual([home.ana, home.berta].sort());
    expect(ok(await h.berta.send("GET", `/api/v1/households/${home.id}/notifications`)).items[0]).toMatchObject({ title: "Tarea sin responsable", body: "«Solo Carlos» se ha quedado sin nadie asignado" });
    // El historial sigue diciendo quién lo hizo.
    expect(await h.interventions(alone.id)).toMatchObject([{ performedByMemberId: home.carlos }]);
  });

  // ------------------------------------------------------------------ Reconciliación

  it("RF-MAN-31 (módulo desactivado): la baja que no se entregó la aplica la conciliación, una vez; a quien ha vuelto no se le quita nada", async () => {
    const own = await h.newHome();
    const [gone, back] = [await h.join(own.id, null, "MEMBER"), await h.join(own.id, null, "MEMBER")];
    const make = async (memberId: string) => ok(await h.ana.send("POST", own.M("/tasks"), { title: "Tarea", dueDate: day(5), assigneeMemberIds: [memberId] }), 201).id as string;
    const [left, kept] = [await make(gone), await make(back)];
    await integrationDb().updateTable("core_member").set({ status: "LEFT" }).where("id", "=", gone).execute();
    await reconcileHousehold(h.source(own));
    await reconcileHousehold(h.source(own));
    expect(await h.taskRow(left)).toMatchObject({ assigneeMode: "ANYONE" });
    expect(await h.notices(own, "maintenance.task.unassigned")).toHaveLength(2);
    await onMemberLeft({ id: createId(), event: "core.member.left", payload: { memberId: back }, actor: { kind: "user", memberId: own.ana }, occurredAt: new Date(), householdId: own.id, db: h.source(own).db, now: new Date() });
    expect(await h.taskRow(kept)).toMatchObject({ assigneeMode: "FIXED" });
  });

  it("RF-MAN-18 (c, reconciliación): con todo en su sitio no escribe nada ni repite avisos", async () => {
    const task = await create({ ...turns(), dueDate: day(2), leadTimes: [1_440] });
    // El aviso de «un día antes», ya enviado: una hora después de su momento (09:00 de mañana), sea
    // cual sea la hora a la que corre la prueba.
    const later = zonedInstant(day(1), "10:00", "Europe/Madrid");
    await scanReminders({ now: later });
    const before = [await reminderIds(task.id), (await h.notices(home, "core.reminder.due")).length];
    expect(before[1]).toBeGreaterThan(0);
    await reconcile();
    await reconcile();
    await scanReminders({ now: later });
    expect([await reminderIds(task.id), (await h.notices(home, "core.reminder.due")).length]).toEqual(before);
    expect(await h.turnOf(task.id)).toBe(home.ana);
  });

  it("RF-MAN-18 (c, reconciliación): repara la activa sin recordatorio, el que sobra y el de una tarea que no existe", async () => {
    const [lost, stopped, gone] = [await create({ title: "Sin" }), await create({ title: "Pausada" }), await create({ title: "Borrada" })];
    const db = integrationDb();
    await db.deleteFrom("core_reminder").where("refId", "=", lost.id).execute();
    await db.updateTable("maintenance_task").set({ status: "PAUSED", nextDueDate: null }).where("id", "=", stopped.id).execute();
    await db.deleteFrom("maintenance_task").where("id", "=", gone.id).execute();
    await reconcile();
    expect(await pending(lost.id)).toMatchObject([{ seq: 0, dueDate: day(3) }]);
    expect(await pending(stopped.id)).toHaveLength(0);
    expect(await pending(gone.id)).toHaveLength(0);
  });

  it("RF-MAN-30 (b, reconciliación): el pendiente de una ocurrencia ya cerrada se completa u omite antes de crear el actual, y el turno avanza", async () => {
    const [done, skipped] = [await create(turns()), await create(turns())];
    const db = integrationDb();
    // La ocurrencia se cerró en la tarea, pero su recordatorio no (una copia restaurada a medias).
    for (const task of [done, skipped]) await db.updateTable("maintenance_task").set({ occurrenceSeq: 1, nextDueDate: day(368), seriesDate: day(368) }).where("id", "=", task.id).execute();
    await db
      .insertInto("maintenance_intervention")
      .values({ id: createId(), householdId: home.id, propertyId: home.propertyId, taskId: done.id, taskOccurrenceSeq: 0, kind: "TASK_COMPLETION", title: "Purgar", performedOn: day(-1) })
      .execute();
    await reconcile();
    await reconcile();
    expect((await h.reminders(done.id)).map(({ seq, status, completedOn, assignees }) => ({ seq, status, completedOn, assignees }))).toEqual([
      { seq: 0, status: "DONE", completedOn: day(-1), assignees: [home.ana] },
      { seq: 1, status: "PENDING", completedOn: null, assignees: [home.berta] },
    ]);
    expect((await h.reminders(skipped.id)).map((row) => row.status)).toEqual(["SKIPPED", "PENDING"]);
    for (const task of [done, skipped]) expect(await h.turnOf(task.id)).toBe(home.berta);
    // Los eventos que emite (`origin: "MODULE"`) son eco: entregarlos no cierra otra.
    await h.deliver(home);
    expect((await h.taskRow(done.id)).occurrenceSeq).toBe(1);
    expect(await h.interventions(done.id)).toHaveLength(1);
  });

  it("RF-MAN-20 (b, reconciliación): si el evento del núcleo se perdió, el trabajo cierra la ocurrencia", async () => {
    const task = await create(turns());
    await mark(h.berta, task.id, "complete");
    await integrationDb().deleteFrom("core_event_outbox").where("householdId", "=", home.id).execute();
    await reconcile();
    await reconcile();
    expect(await h.interventions(task.id)).toMatchObject([{ performedByMemberId: home.berta, performedOn: today }]);
    expect(await pending(task.id)).toMatchObject([{ seq: 1, assignees: [home.berta] }]);
  });

  it("RF-MAN-20 (vivienda archivada): se puede completar sin que vuelva ningún recordatorio, y el trabajo no lo resucita", async () => {
    const beach = ok(await h.ana.send("POST", home.M("/properties"), { name: "Playa", kind: "SECOND_RESIDENCE" }), 201);
    const task = await create({ propertyId: beach.id, ...turns() });
    ok(await h.ana.send("POST", home.M(`/properties/${beach.id}/archive`)));
    const ctx = await h.contextOf(h.ana, home);
    expect((await completeTask(ctx, { householdId: home.id, taskId: task.id, occurrenceSeq: 0 }, h.t)).task.occurrenceSeq).toBe(1);
    await reconcile();
    expect(await pending(task.id)).toHaveLength(0);
    expect(await h.turnOf(task.id)).toBe(home.berta);
  });
});
