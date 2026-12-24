import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, waitForLockWaiters } from "@/core/testing/integration";
import { completeTask, skipTask } from "@/modules/maintenance/server/task-occurrences.service";
import { copyRecurringTasks, dueTasks, moveTasksOfAsset, nextTasksOfAssets, pauseTasksOfAsset, scheduleTemplates } from "@/modules/maintenance/server/task-links";
import { resolveTasks } from "@/modules/maintenance/server/task-resolver";
import { createTask, getTask, rescheduleTask, resumeTask, updateTask } from "@/modules/maintenance/server/tasks.service";
import { startTasksHarness, type Home, type Reply, type TasksHarness, type User } from "./maintenance-tasks.harness";

// Tareas de Mantenimiento contra PostgreSQL REAL (docs/spec/06-mantenimiento.md, RF-MAN-18 a 27,
// 29, 30 y 59). Lo que depende del reloj llama a los servicios con un contexto de fecha fija; los
// permisos, el aislamiento y las carreras, a la API. Los recordatorios, los eventos del núcleo y la
// reconciliación están en `maintenance-task-reminders.int.test.ts`.

const today = todayIn("Europe/Madrid", new Date());
const day = (days: number): PlainDate => addToPlainDate(today, { days });
const yearly = { unit: "YEAR", every: 1, anchor: "DUE" } as const;
const monthlyDone = { unit: "MONTH", every: 3, anchor: "COMPLETION" } as const;

describe.skipIf(!integrationDatabaseAvailable())("mantenimiento: tareas (PostgreSQL)", () => {
  let h: TasksHarness;
  let home: Home;

  beforeAll(async () => {
    h = await startTasksHarness("fogarr_man_tasks");
  });
  afterAll(async () => h?.stop());
  beforeEach(async () => {
    home = await h.newHome();
  });

  const ok = (reply: Reply, status = 200) => {
    expect(reply.status, reply.text).toBe(status);
    return reply.json;
  };
  const create = async (body: Record<string, unknown>, user: User = h.ana) => ok(await user.send("POST", home.M("/tasks"), { title: "Purgar", dueDate: day(3), ...body }), 201);
  const complete = (user: User, id: string, occurrenceSeq: number, body: Record<string, unknown> = {}) => user.send("POST", home.M(`/tasks/${id}/complete`), { occurrenceSeq, ...body });
  /** Contexto de Ana a mediodía (Madrid) de una fecha fija. */
  const at = (date: string, user: User = h.ana) => h.contextOf(user, home, new Date(`${date}T11:00:00Z`));

  // ------------------------------------------------------------------ Alta y periodicidad

  describe("alta y periodicidad", () => {
    it("RF-MAN-18 (a, c): una puntual nace en la vivienda por defecto con UN recordatorio, y al completarla queda DONE sin fecha", async () => {
      const task = await create({});
      expect(task).toMatchObject({ propertyId: home.propertyId, status: "ACTIVE", occurrenceSeq: 0, recurrence: null, overdue: false, upcomingDates: [day(3)], assigneeMode: "ANYONE" });
      expect(await h.reminders(task.id)).toMatchObject([{ seq: 0, status: "PENDING", dueDate: day(3), title: "Purgar", recurrence: null, leadTimes: [10_080, 1_440], assignees: [] }]);

      const done = ok(await complete(h.ana, task.id, 0));
      expect(done.task).toMatchObject({ status: "DONE", nextDueDate: null, occurrenceSeq: 1, lastCompletedOn: today, canComplete: false });
      expect((await h.reminders(task.id)).map((row) => row.status)).toEqual(["DONE"]);
      // Terminada: ni se completa otra vez ni se pausa.
      expect((await complete(h.berta, task.id, 1)).json.code).toBe("TASK_NOT_ACTIVE");
      expect((await h.ana.send("POST", home.M(`/tasks/${task.id}/pause`))).json.code).toBe("TASK_NOT_ACTIVE");
    });

    it("RF-MAN-18 (saltar una puntual): también queda DONE, sin fecha y sin intervención", async () => {
      const task = await create({});
      expect(ok(await h.ana.send("POST", home.M(`/tasks/${task.id}/skip`), { occurrenceSeq: 0 }))).toMatchObject({ status: "DONE", nextDueDate: null });
      expect(await h.interventions(task.id)).toHaveLength(0);
      expect((await h.reminders(task.id)).map((row) => row.status)).toEqual(["SKIPPED"]);
    });

    it("RF-MAN-18 (b): rechaza un intervalo que no es entero positivo y datos cruzados", async () => {
      for (const every of [0, 1.5]) expect((await h.ana.send("POST", home.M("/tasks"), { title: "X", dueDate: day(1), recurrence: { ...yearly, every } })).status).toBeGreaterThanOrEqual(400);
      expect((await h.ana.send("POST", home.M("/tasks"), { dueDate: day(1) })).json).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "title" } });
      const other = await h.ana.send("POST", home.M("/properties"), { name: "Playa", kind: "SECOND_RESIDENCE" });
      const asset = await h.newAsset(home, "Caldera");
      expect((await h.ana.send("POST", home.M("/tasks"), { title: "X", dueDate: day(1), assetId: asset, propertyId: ok(other, 201).id })).json).toMatchObject({ data: { field: "assetId" } });
      const retired = await h.newAsset(home, "Vieja", { status: "RETIRED", retiredOn: today });
      expect((await h.ana.send("POST", home.M("/tasks"), { title: "X", dueDate: day(1), assetId: retired })).json.code).toBe("ASSET_RETIRED");
    });

    it("RF-MAN-19 (a): con anclaje COMPLETION la siguiente sale del día en que se hizo", async () => {
      const ctx = await at("2027-03-10");
      const task = await createTask(ctx, { householdId: home.id, title: "Filtros", dueDate: "2027-03-01", recurrence: monthlyDone }, h.t);
      const { task: next } = await completeTask(ctx, { householdId: home.id, taskId: task.id, occurrenceSeq: 0, performedOn: "2027-03-05" }, h.t);
      expect(next).toMatchObject({ nextDueDate: "2027-06-05", lastCompletedOn: "2027-03-05", occurrenceSeq: 1 });
    });

    it("RF-MAN-19 (b, c): con anclaje DUE, atrasada dos ciclos solo deja una, adelantada no repite fecha y el día 31 no deriva", async () => {
      const monthly = { unit: "MONTH", every: 1, anchor: "DUE" } as const;
      const ctx = await at("2027-03-15");
      const late = await createTask(ctx, { householdId: home.id, title: "Tarde", dueDate: "2027-01-31", recurrence: monthly }, h.t);
      expect((await completeTask(ctx, { householdId: home.id, taskId: late.id, occurrenceSeq: 0 }, h.t)).task.nextDueDate).toBe("2027-03-31");
      const early = await createTask(ctx, { householdId: home.id, title: "Pronto", dueDate: "2027-03-31", recurrence: monthly }, h.t);
      expect((await completeTask(ctx, { householdId: home.id, taskId: early.id, occurrenceSeq: 0 }, h.t)).task.nextDueDate).toBe("2027-04-30");
      expect((await completeTask(await at("2027-04-30"), { householdId: home.id, taskId: early.id, occurrenceSeq: 1 }, h.t)).task.nextDueDate).toBe("2027-05-31");
    });

    it("RF-MAN-19 (editar): cambiar el intervalo conserva la serie aunque la ocurrencia esté pospuesta; pasar a calendario fijo parte de la prevista", async () => {
      const ctx = await at("2027-09-01");
      const task = await createTask(ctx, { householdId: home.id, title: "Caldera", dueDate: "2027-10-01", recurrence: yearly }, h.t);
      await rescheduleTask(ctx, { householdId: home.id, taskId: task.id, dueDate: "2027-11-10" }, h.t);
      const slower = await updateTask(ctx, { householdId: home.id, taskId: task.id, recurrence: { ...yearly, every: 2 } }, h.t);
      expect(slower).toMatchObject({ nextDueDate: "2027-11-10", upcomingDates: ["2027-11-10", "2029-10-01", "2031-10-01"] });

      const loose = await createTask(ctx, { householdId: home.id, title: "Filtro", dueDate: "2027-10-05", recurrence: monthlyDone }, h.t);
      const fixed = await updateTask(ctx, { householdId: home.id, taskId: loose.id, recurrence: yearly }, h.t);
      expect(fixed.upcomingDates).toEqual(["2027-10-05", "2028-10-05", "2029-10-05"]);
      // A puntual: al completarla, termina.
      await updateTask(ctx, { householdId: home.id, taskId: loose.id, recurrence: null }, h.t);
      expect((await completeTask(ctx, { householdId: home.id, taskId: loose.id, occurrenceSeq: 0 }, h.t)).task.status).toBe("DONE");
    });
  });

  // ------------------------------------------------------------------ Completar

  describe("completar", () => {
    it("RF-MAN-20 (a) y RF-MAN-22 (b): deja una intervención con quién, notas y los pasos marcados, y programa la siguiente", async () => {
      const asset = await h.newAsset(home, "Caldera");
      const task = await create({ assetId: asset, recurrence: yearly, checklist: [{ text: "Cerrar" }, { text: "Purgar" }] });
      const [first] = task.checklist;
      const done = ok(await complete(h.eva, task.id, 0, { performedByMemberId: home.carlos, notes: "Todo bien", durationMinutes: 30, checklistDone: [first.id, "s-que-ya-no-esta"], performedOn: day(-1) }));
      expect(done.intervention).toMatchObject({
        kind: "TASK_COMPLETION", taskId: task.id, assetId: asset, taskOccurrenceSeq: 0, title: "Purgar", performedOn: day(-1), performedByMemberId: home.carlos,
        createdByMemberId: home.eva, notes: "Todo bien", durationMinutes: 30, checklistDone: [{ id: first.id, text: "Cerrar" }],
      });
      expect(done.task).toMatchObject({ occurrenceSeq: 1, nextDueDate: addToPlainDate(day(3), { years: 1 }), status: "ACTIVE" });
      expect((await h.reminders(task.id)).map(({ seq, status, dueDate }) => ({ seq, status, dueDate }))).toEqual([
        { seq: 0, status: "DONE", dueDate: day(3) },
        { seq: 1, status: "PENDING", dueDate: addToPlainDate(day(3), { years: 1 }) },
      ]);
      expect(ok(await h.eva.send("GET", home.M(`/tasks/${task.id}`))).recentInterventions).toHaveLength(1);
      expect(await h.activity(home, "maintenance.task.completed")).toHaveLength(1);
    });

    it("RF-MAN-20 (d): no se admite una fecha futura", async () => {
      const task = await create({});
      expect((await complete(h.ana, task.id, 0, { performedOn: day(2) })).json).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "performedOn" } });
      expect(await h.taskRow(task.id)).toMatchObject({ occurrenceSeq: 0, status: "ACTIVE" });
      expect((await complete(h.ana, task.id, 5)).json).toMatchObject({ data: { field: "occurrenceSeq" } });
    });

    it("RF-MAN-20 (c, f): el reintento de quien la completó ese día devuelve la misma intervención; a otra persona, u otro día, 409 con lo que pasó", async () => {
      const task = await create({ recurrence: yearly });
      const first = ok(await complete(h.ana, task.id, 0));
      const again = ok(await complete(h.ana, task.id, 0));
      expect(again.intervention.id).toBe(first.intervention.id);
      expect(again.task).toMatchObject({ occurrenceSeq: 1 });
      const other = await complete(h.berta, task.id, 0);
      expect(other.status).toBe(409);
      expect(other.json).toMatchObject({ code: "OCCURRENCE_ALREADY_CLOSED", data: { outcome: "COMPLETED", interventionId: first.intervention.id, performedOn: today, performedByMemberId: home.ana } });
      expect((await complete(h.ana, task.id, 0, { performedOn: day(-1) })).status).toBe(409);
      ok(await h.ana.send("POST", home.M(`/tasks/${task.id}/skip`), { occurrenceSeq: 1 }));
      expect((await complete(h.ana, task.id, 1)).json).toMatchObject({ code: "OCCURRENCE_ALREADY_CLOSED", data: { outcome: "SKIPPED", interventionId: null } });
      expect(await h.interventions(task.id)).toHaveLength(1);
    });

    it("RF-MAN-20 (e): la misma Idempotency-Key repite la respuesta sin cerrar otra", async () => {
      const task = await create({ recurrence: yearly });
      const headers = { "idempotency-key": "clave-de-prueba-0123456789" };
      const url = home.M(`/tasks/${task.id}/complete`);
      const first = ok(await h.berta.send("POST", url, { occurrenceSeq: 0 }, headers));
      expect(ok(await h.berta.send("POST", url, { occurrenceSeq: 0 }, headers)).intervention.id).toBe(first.intervention.id);
      expect((await h.taskRow(task.id)).occurrenceSeq).toBe(1);
    });

    it("RF-MAN-20 (c) y RF-MAN-30 (b): dos personas completan A LA VEZ: una intervención, una siguiente y el turno avanza una vez", async () => {
      const task = await create({ recurrence: yearly, assigneeMode: "ROTATION", rotationMemberIds: [home.ana, home.berta, home.carlos] });
      // La fila de la tarea, retenida: las dos peticiones están de verdad esperando a la vez.
      const hold = await holdInTransaction((trx) => trx.selectFrom("maintenance_task").select("id").where("id", "=", task.id).forUpdate().execute());
      const both = Promise.all([complete(h.ana, task.id, 0), complete(h.berta, task.id, 0)]);
      try {
        await waitForLockWaiters(2);
      } finally {
        await hold.release();
      }
      const replies = await both;
      expect(replies.map((reply) => reply.status).sort(), replies.map((reply) => reply.text).join("\n")).toEqual([200, 409]);
      expect(await h.interventions(task.id)).toHaveLength(1);
      expect(await h.taskRow(task.id)).toMatchObject({ occurrenceSeq: 1 });
      expect(await h.turnOf(task.id)).toBe(home.berta);
      const reminders = await h.reminders(task.id);
      expect(reminders.map(({ seq, status }) => [seq, status])).toEqual([[0, "DONE"], [1, "PENDING"]]);
      expect(reminders[1]?.assignees).toEqual([home.berta]);
    });

    it("RF-MAN-20 (coste): exige permiso de costes; el coste queda en la intervención y crea su gasto", async () => {
      const task = await create({ recurrence: yearly });
      const cost = { amountCents: 9_000 };
      expect((await complete(h.eva, task.id, 0, { cost })).status).toBe(403);
      const done = ok(await complete(h.carlos, task.id, 0, { cost }));
      expect(done.intervention).toMatchObject({ costCents: 9_000 });
      expect(done.expenseNotCreated).toBeNull();
      // La respuesta se guarda para repetirla: el coste entero se pide aparte.
      expect(done.intervention).not.toHaveProperty("cost");
      expect(ok(await h.carlos.send("GET", home.M(`/interventions/${done.intervention.id}`))).cost).toMatchObject({ amountCents: 9_000, status: "LINKED" });
      // Quien no ve importes la ve sin ellos.
      expect(ok(await h.eva.send("GET", home.M(`/tasks/${task.id}`))).recentInterventions[0]).toMatchObject({ costCents: null });
    });
  });

  // ------------------------------------------------------------------ Saltar, posponer, pausar

  describe("saltar, posponer y pausar", () => {
    it("RF-MAN-21 (a): saltar no crea intervención, deja actividad con el motivo y programa la siguiente", async () => {
      const task = await create({ recurrence: yearly });
      const next = ok(await h.eva.send("POST", home.M(`/tasks/${task.id}/skip`), { occurrenceSeq: 0, reason: "No hace falta" }));
      expect(next).toMatchObject({ occurrenceSeq: 1, nextDueDate: addToPlainDate(day(3), { years: 1 }), lastCompletedOn: null });
      expect(await h.interventions(task.id)).toHaveLength(0);
      expect(await h.activity(home, "maintenance.task.skipped")).toMatchObject([{ changes: { reason: { to: "No hace falta" } } }]);
      expect((await h.eva.send("POST", home.M(`/tasks/${task.id}/skip`), { occurrenceSeq: 0 })).json.code).toBe("OCCURRENCE_ALREADY_CLOSED");
    });

    it("RF-MAN-21 (b): posponer mueve el mismo recordatorio y no la serie", async () => {
      const ctx = await at("2027-09-01");
      const task = await createTask(ctx, { householdId: home.id, title: "Caldera", dueDate: "2027-10-01", recurrence: yearly }, h.t);
      const later = await rescheduleTask(ctx, { householdId: home.id, taskId: task.id, dueDate: "2027-12-01" }, h.t);
      expect(later).toMatchObject({ nextDueDate: "2027-12-01", occurrenceSeq: 0, upcomingDates: ["2027-12-01", "2028-10-01", "2029-10-01"] });
      expect(await h.reminders(task.id)).toMatchObject([{ seq: 0, status: "PENDING", dueDate: "2027-12-01" }]);
      expect((await completeTask(await at("2027-12-02"), { householdId: home.id, taskId: task.id, occurrenceSeq: 0 }, h.t)).task.nextDueDate).toBe("2028-10-01");
    });

    it("RF-MAN-21 (c) y RF-MAN-30 (c): pausar cancela el recordatorio, reanudar lo recrea con su fecha, y el turno no se mueve", async () => {
      const task = await create({ recurrence: yearly, assigneeMode: "ROTATION", rotationMemberIds: [home.berta, home.carlos] });
      const paused = ok(await h.carlos.send("POST", home.M(`/tasks/${task.id}/pause`)));
      expect(paused).toMatchObject({ status: "PAUSED", nextDueDate: null, assigneeMemberIds: [home.berta], upcomingDates: [] });
      expect((await h.reminders(task.id)).map((row) => row.status)).toEqual(["CANCELLED"]);
      expect((await complete(h.ana, task.id, 0)).json.code).toBe("TASK_NOT_ACTIVE");
      const resumed = ok(await h.carlos.send("POST", home.M(`/tasks/${task.id}/resume`), { dueDate: day(40) }));
      expect(resumed).toMatchObject({ status: "ACTIVE", nextDueDate: day(40), occurrenceSeq: 0 });
      expect(await h.reminders(task.id)).toMatchObject([{ status: "PENDING", dueDate: day(40), assignees: [home.berta] }]);
      ok(await h.carlos.send("POST", home.M(`/tasks/${task.id}/reschedule`), { dueDate: day(41) }));
      expect(await h.turnOf(task.id)).toBe(home.berta);
      expect((await h.carlos.send("POST", home.M(`/tasks/${task.id}/resume`), { dueDate: day(1) })).json.code).toBe("TASK_ALREADY_ACTIVE");
    });
  });

  // ------------------------------------------------------------------ Vistas

  describe("listado", () => {
    const titles = async (query: string, user: User = h.ana) => ok(await user.send("GET", home.M(`/tasks${query}`))).items.map((item: { title: string }) => item.title);

    it("RF-MAN-26 (a, c): por fecha prevista, con las vencidas señaladas y paginado por cursor; las que no tienen fecha, al final", async () => {
      await create({ title: "C", dueDate: day(20) });
      await create({ title: "A", dueDate: day(-1) });
      await create({ title: "B", dueDate: today });
      const paused = await create({ title: "P" });
      ok(await h.ana.send("POST", home.M(`/tasks/${paused.id}/pause`)));
      const list = ok(await h.eva.send("GET", home.M("/tasks")));
      expect(list.items.map((item: { title: string; overdue: boolean }) => [item.title, item.overdue])).toEqual([["A", true], ["B", false], ["C", false]]);
      expect(await titles(`?dueBefore=${today}`)).toEqual(["A", "B"]);
      expect(await titles("?status=PAUSED")).toEqual(["P"]);
      const seen: string[] = [];
      let cursor: string | null = "";
      while (cursor !== null) {
        const page: { items: Array<{ title: string }>; nextCursor: string | null } = ok(await h.ana.send("GET", home.M(`/tasks?status=ALL&limit=1${cursor ? `&cursor=${cursor}` : ""}`)));
        seen.push(...page.items.map((item) => item.title));
        cursor = page.nextCursor;
      }
      expect(seen).toEqual(["A", "B", "C", "P"]);
    });

    it("RF-MAN-27: prioridad y duración llegan al listado, que se filtra por prioridad; en el inicio, lo urgente vencido va delante", async () => {
      await create({ title: "urgente lejana", dueDate: day(20), priority: "HIGH", estimatedMinutes: 90 });
      for (let days = 9; days >= 3; days -= 1) await create({ title: `atrasada ${days}`, dueDate: day(-days) });
      await create({ title: "baja", dueDate: day(-2), priority: "LOW" });
      await create({ title: "urgente reciente", dueDate: day(-1), priority: "HIGH" });
      await create({ title: "urgente antigua", dueDate: day(-4), priority: "HIGH" });
      const high = ok(await h.eva.send("GET", home.M("/tasks?priority=HIGH")));
      expect(high.items.map((item: { title: string }) => item.title)).toEqual(["urgente antigua", "urgente reciente", "urgente lejana"]);
      expect(high.items[2]).toMatchObject({ priority: "HIGH", estimatedMinutes: 90, overdue: false });
      expect(await titles(`?priority=HIGH&dueBefore=${day(-1)}`)).toEqual(["urgente antigua", "urgente reciente"]);
      expect(await titles("?priority=LOW")).toEqual(["baja"]);
      expect((await h.ana.send("GET", home.M("/tasks?priority=URGENT"))).status).toBe(400);
      const overdue = ok(await h.ana.send("GET", home.M("/overview"))).overdueTasks;
      expect(overdue.total).toBe(10);
      expect(overdue.items.map((item: { title: string }) => item.title)).toEqual(["urgente antigua", "urgente reciente", "atrasada 9", "atrasada 8", "atrasada 7"]);
    });

    it("RF-MAN-26 (b): «Mías» son las fijas del miembro, las de turnos cuando le toca y las de cualquiera", async () => {
      await create({ title: "cualquiera", dueDate: day(1) });
      await create({ title: "de Ana", dueDate: day(2), assigneeMemberIds: [home.ana] });
      await create({ title: "de Carlos", dueDate: day(3), assigneeMode: "FIXED", assigneeMemberIds: [home.carlos, home.berta] });
      const turn = await create({ title: "por turnos", dueDate: day(4), recurrence: yearly, assigneeMode: "ROTATION", rotationMemberIds: [home.ana, home.carlos] });
      expect(await titles(`?assigneeMemberId=${home.carlos}`)).toEqual(["cualquiera", "de Carlos"]);
      expect(await titles("?assigneeMemberId=me")).toEqual(["cualquiera", "de Ana", "por turnos"]);
      ok(await complete(h.eva, turn.id, 0));
      expect(await titles("?assigneeMemberId=me", h.carlos)).toEqual(["cualquiera", "de Carlos", "por turnos"]);
    });

    it("RF-MAN-26 (filtros): por elemento, y por estancia también las de los elementos que están en ella; sin las de una vivienda archivada", async () => {
      const room = ok(await h.ana.send("POST", home.M(`/properties/${home.propertyId}/rooms`), { name: "Cocina" }), 201);
      const asset = await h.newAsset(home, "Horno", { roomId: room.id });
      await create({ title: "horno", dueDate: day(1), assetId: asset });
      await create({ title: "cocina", dueDate: day(2), roomId: room.id });
      const beach = ok(await h.ana.send("POST", home.M("/properties"), { name: "Playa", kind: "SECOND_RESIDENCE" }), 201);
      const far = await create({ title: "playa", dueDate: day(3), propertyId: beach.id });
      expect((await h.ana.send("POST", home.M("/tasks"), { title: "X", dueDate: day(1), propertyId: beach.id, roomId: room.id })).json).toMatchObject({ data: { field: "roomId" } });
      expect(await titles(`?roomId=${room.id}`)).toEqual(["horno", "cocina"]);
      expect(await titles(`?assetId=${asset}`)).toEqual(["horno"]);
      ok(await h.ana.send("POST", home.M(`/properties/${beach.id}/archive`)));
      expect(await titles("")).toEqual(["horno", "cocina"]);
      expect(await titles(`?propertyId=${beach.id}`)).toEqual(["playa"]);
      expect((await h.reminders(far.id)).map((row) => row.status)).toEqual(["CANCELLED"]);
      ok(await h.ana.send("POST", home.M(`/properties/${beach.id}/unarchive`)));
      expect((await h.reminders(far.id)).map((row) => row.status)).toEqual(["PENDING"]);
    });
  });

  // ------------------------------------------------------------------ Asignación

  describe("asignación y turnos", () => {
    it("RF-MAN-29 (a, b, c): los fijos se copian al recordatorio, admite a quien no tiene cuenta y avisa solo a los nuevos que no escriben", async () => {
      const nora = await h.join(home.id, null, "MEMBER", "Nora");
      const task = await create({ assigneeMode: "FIXED", assigneeMemberIds: [home.ana, home.carlos, nora], dueDate: "2030-01-05" });
      expect((await h.reminders(task.id))[0]?.assignees.sort()).toEqual([home.ana, home.carlos, nora].sort());
      expect((await h.notices(home, "maintenance.task.assigned")).map((row) => row.recipientMemberId)).toEqual([home.carlos]);
      const inbox = ok(await h.carlos.send("GET", `/api/v1/households/${home.id}/notifications`));
      expect(inbox.items[0]).toMatchObject({ title: "Te han asignado una tarea", body: "Purgar · 5 ene 2030" });

      ok(await h.ana.send("PATCH", home.M(`/tasks/${task.id}`), { assigneeMemberIds: [home.carlos, home.berta] }));
      expect((await h.notices(home, "maintenance.task.assigned")).map((row) => row.recipientMemberId).sort()).toEqual([home.carlos, home.berta].sort());
      expect((await h.reminders(task.id))[0]?.assignees.sort()).toEqual([home.carlos, home.berta].sort());
      ok(await h.ana.send("PATCH", home.M(`/tasks/${task.id}`), { assigneeMode: "ANYONE" }));
      expect((await h.reminders(task.id))[0]?.assignees).toEqual([]);
    });

    it("RF-MAN-29 (a): 422 con un miembro de otro hogar, uno que salió, ninguno o el modo cruzado", async () => {
      const other = await h.newHome();
      const gone = await h.join(home.id, null, "MEMBER", "Ido");
      await integrationDb().updateTable("core_member").set({ status: "LEFT" }).where("id", "=", gone).execute();
      const attempt = async (body: Record<string, unknown>) => (await h.ana.send("POST", home.M("/tasks"), { title: "X", dueDate: day(1), ...body })).json;
      for (const id of [other.ana, gone]) expect(await attempt({ assigneeMode: "FIXED", assigneeMemberIds: [id] })).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "assigneeMemberIds" } });
      expect(await attempt({ assigneeMode: "FIXED" })).toMatchObject({ data: { field: "assigneeMemberIds" } });
      expect(await attempt({ assigneeMode: "ANYONE", assigneeMemberIds: [home.ana] })).toMatchObject({ data: { field: "assigneeMemberIds" } });
      expect(await attempt({ recurrence: yearly, rotationMemberIds: [home.ana, home.ana] })).toMatchObject({ data: { field: "rotationMemberIds" } });
      expect(await attempt({ recurrence: yearly, rotationMemberIds: [other.ana] })).toMatchObject({ data: { field: "rotationMemberIds" } });
      expect(await attempt({ assigneeMode: "ROTATION", rotationMemberIds: [home.ana] })).toMatchObject({ data: { field: "assigneeMode" } });
    });

    it("RF-MAN-30 (a, b, d): solo quien tiene el turno está asignado; completar y saltar lo pasan al siguiente, lo haga quien lo haga", async () => {
      const task = await create({ recurrence: yearly, assigneeMode: "ROTATION", rotationMemberIds: [home.carlos, home.berta] });
      expect(task).toMatchObject({ assigneeMemberIds: [home.carlos], nextAssigneeMemberId: home.berta, rotationMemberIds: [home.carlos, home.berta] });
      expect((await h.reminders(task.id))[0]?.assignees).toEqual([home.carlos]);
      expect(ok(await complete(h.eva, task.id, 0)).task).toMatchObject({ assigneeMemberIds: [home.berta], nextAssigneeMemberId: home.carlos });
      expect(ok(await h.eva.send("POST", home.M(`/tasks/${task.id}/skip`), { occurrenceSeq: 1 }))).toMatchObject({ assigneeMemberIds: [home.carlos] });
      expect((await h.reminders(task.id)).map((row) => row.assignees)).toEqual([[home.carlos], [home.berta], [home.carlos]]);
      // El reintento no vuelve a moverlo.
      expect((await complete(h.eva, task.id, 0)).status).toBe(200);
      expect(await h.turnOf(task.id)).toBe(home.carlos);
    });

    it("RF-MAN-30 (editar): conserva a quién le toca; pasar a puntual sin cambiar el reparto, 422; quitar los turnos borra el del núcleo", async () => {
      const task = await create({ recurrence: yearly, assigneeMode: "ROTATION", rotationMemberIds: [home.ana, home.berta] });
      ok(await complete(h.ana, task.id, 0));
      expect(ok(await h.ana.send("PATCH", home.M(`/tasks/${task.id}`), { rotationMemberIds: [home.carlos, home.berta, home.ana] }))).toMatchObject({ assigneeMemberIds: [home.berta], nextAssigneeMemberId: home.ana });
      expect((await h.ana.send("PATCH", home.M(`/tasks/${task.id}`), { recurrence: null })).json).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "assigneeMode" } });
      expect(ok(await h.ana.send("PATCH", home.M(`/tasks/${task.id}`), { recurrence: null, assigneeMode: "FIXED", assigneeMemberIds: [home.carlos] }))).toMatchObject({ recurrence: null, assigneeMemberIds: [home.carlos], rotationMemberIds: [] });
      expect(await integrationDb().selectFrom("core_rotation").select("id").where("refId", "=", task.id).execute()).toHaveLength(0);
      expect((await h.reminders(task.id)).at(-1)).toMatchObject({ rotationId: null, assignees: [home.carlos] });
    });
  });

  // ------------------------------------------------------------------ Permisos y aislamiento

  describe("permisos y aislamiento", () => {
    it("RF-MAN-18 (permisos): LIMITED lee, completa y salta; MEMBER crea y edita; solo ADMIN borra", async () => {
      const task = await create({ recurrence: yearly }, h.carlos);
      const url = home.M(`/tasks/${task.id}`);
      expect((await h.eva.send("POST", home.M("/tasks"), { title: "X", dueDate: day(1) })).status).toBe(403);
      for (const [method, path, body] of [["PATCH", "", { title: "Y" }], ["POST", "/pause", {}], ["POST", "/reschedule", { dueDate: day(9) }], ["DELETE", "", {}]] as const) {
        expect((await h.eva.send(method, `${url}${path}`, body)).status, path).toBe(403);
      }
      expect((await h.carlos.send("DELETE", url)).status).toBe(403);
      ok(await complete(h.eva, task.id, 0));
      expect(ok(await h.berta.send("DELETE", url))).toEqual({ id: task.id, deleted: true });
      expect((await h.ana.send("GET", url)).status).toBe(404);
      // El historial sobrevive y no queda ningún recordatorio pendiente.
      expect(await integrationDb().selectFrom("maintenance_intervention").select("taskId").where("householdId", "=", home.id).execute()).toEqual([{ taskId: null }]);
      expect((await h.reminders(task.id)).some((row) => row.status === "PENDING")).toBe(false);
    });

    it("RF-MAN-18 (aislamiento): una tarea de otro hogar responde 404 idéntico a uno inventado, en todas las rutas", async () => {
      const task = await create({ recurrence: yearly });
      const other = await h.newHome();
      const routes: Array<[string, string, unknown]> = [["GET", "", undefined], ["PATCH", "", { title: "Y" }], ["POST", "/complete", { occurrenceSeq: 0 }], ["POST", "/skip", { occurrenceSeq: 0 }], ["POST", "/reschedule", { dueDate: day(9) }], ["POST", "/pause", {}], ["POST", "/resume", { dueDate: day(9) }], ["POST", "/supplies/add-to-list", { items: [{ text: "Sal" }] }], ["DELETE", "", {}]];
      for (const [method, path, body] of routes) {
        const foreign = await h.ana.send(method, other.M(`/tasks/${task.id}${path}`), body);
        const invented = await h.ana.send(method, other.M(`/tasks/inventada${path}`), body);
        expect(foreign.status, `${method} ${path}`).toBe(404);
        expect(foreign.json).toEqual(invented.json);
      }
      const asset = await h.newAsset(home, "Caldera");
      expect((await h.ana.send("POST", other.M("/tasks"), { title: "X", dueDate: day(1), assetId: asset })).status).toBe(404);
      expect((await h.ana.send("POST", other.M("/templates"), { fromTaskId: task.id })).status).toBe(404);
      expect(await resolveTasks(await h.contextOf(h.ana, other), [task.id])).toEqual([]);
      expect(await resolveTasks(await h.contextOf(h.ana, home), [task.id])).toMatchObject([{ id: task.id, title: "Purgar" }]);
      expect((await h.taskRow(task.id)).occurrenceSeq).toBe(0);
    });
  });

  // ------------------------------------------------------------------ Plantillas

  describe("plantillas", () => {
    it("RF-MAN-23 (b, c): las de sistema llegan traducidas y crear una tarea copia sus textos", async () => {
      const { items } = ok(await h.eva.send("GET", home.M("/templates?assetCategoryKey=boiler")));
      expect(items.map((item: { key: string }) => item.key)).toEqual(["boilerService", "gasInspection", "radiatorBleed"]);
      expect(items[0]).toMatchObject({ isSystem: true, title: "Revisión de caldera", requiresProfessional: true, checklist: [{ id: "s1", text: "Pedir cita al servicio técnico" }, {}, {}] });
      expect(items[0].suggestedDueDate).toMatch(/-09-01$/);
      const raw = await integrationDb().selectFrom("maintenance_task_template").select("title").where("key", "=", "boilerService").executeTakeFirstOrThrow();
      expect(raw.title).toBeNull();
      const salt = await create({ title: undefined, templateKey: "softenerSalt" });
      expect(salt).toMatchObject({ title: "Reponer sal del descalcificador", supplies: ["Sal para descalcificador"], templateKey: "softenerSalt", recurrence: { unit: "MONTH", every: 1, anchor: "COMPLETION" } });
      expect(await create({ title: "La mía", templateKey: "softenerSalt", recurrence: null, supplies: [] })).toMatchObject({ title: "La mía", recurrence: null, supplies: [] });
      expect((await h.ana.send("POST", home.M("/tasks"), { templateKey: "nada", dueDate: day(1) })).json).toMatchObject({ data: { field: "templateKey" } });
    });

    it("RF-MAN-24 (b): programar plantillas al dar de alta un elemento crea sus tareas con su fecha", async () => {
      const asset = await h.newAsset(home, "Caldera");
      const ctx = await h.contextOf(h.carlos, home);
      await ctx.db.transaction((tx) => scheduleTemplates(ctx, tx, { id: asset, propertyId: home.propertyId, roomId: null }, [{ templateKey: "boilerService", dueDate: day(30) }, { templateKey: "radiatorBleed", dueDate: day(10) }], h.t));
      expect((await nextTasksOfAssets(ctx, [asset])).get(asset)).toMatchObject({ title: "Purgar radiadores", dueDate: day(10), overdue: false });
      expect(await dueTasks(ctx, { from: today, to: day(30), limit: 1 })).toMatchObject({ total: 2, items: [{ title: "Purgar radiadores", assetName: "Caldera" }] });
    });

    it("RF-MAN-25: las del hogar solo las ve ese hogar; las de sistema no se tocan (403) pero se duplican; una tarea se guarda como plantilla", async () => {
      const manage = (user: User, body: unknown) => user.send("POST", home.M("/templates"), body);
      expect((await manage(h.carlos, { title: "X" })).status).toBe(403);
      const system = "sys_maintenance_boilerService";
      for (const method of ["PATCH", "DELETE"]) expect((await h.ana.send(method, home.M(`/templates/${system}`), { title: "X" })).json, method).toMatchObject({ code: "SYSTEM_TEMPLATE_READ_ONLY" });
      const copy = ok(await manage(h.berta, { fromTemplateId: system, suggestedMonth: 10 }), 201);
      expect(copy).toMatchObject({ isSystem: false, title: "Revisión de caldera", suggestedMonth: 10, assetCategoryKeys: ["boiler"], checklist: [{ text: "Pedir cita al servicio técnico" }, {}, {}] });
      const asset = await h.newAsset(home, "Caldera", { categoryKey: "boiler" });
      const task = await create({ title: "Mi tarea", assetId: asset, recurrence: monthlyDone, supplies: ["Junta"] });
      const saved = ok(await manage(h.ana, { fromTaskId: task.id }), 201);
      expect(saved).toMatchObject({ title: "Mi tarea", supplies: ["Junta"], recurrence: monthlyDone, assetCategoryKeys: ["boiler"] });

      const other = await h.newHome();
      expect((await h.ana.send("PATCH", other.M(`/templates/${saved.id}`), { title: "X" })).status).toBe(404);
      expect(ok(await h.ana.send("GET", other.M("/templates"))).items.every((item: { isSystem: boolean }) => item.isSystem)).toBe(true);
      expect((await h.ana.send("POST", other.M("/tasks"), { templateKey: saved.key, dueDate: day(1) })).status).toBe(422);

      const used = await create({ title: undefined, templateKey: saved.key });
      expect(ok(await h.ana.send("PATCH", home.M(`/templates/${saved.id}`), { title: "Otra" }))).toMatchObject({ title: "Otra" });
      ok(await h.ana.send("DELETE", home.M(`/templates/${saved.id}`)));
      expect(ok(await h.ana.send("GET", home.M(`/tasks/${used.id}`))).title).toBe("Mi tarea");
    });
  });

  // ------------------------------------------------------------------ Consumibles

  describe("consumibles", () => {
    const add = (user: User, taskId: string, items: unknown[]) => user.send("POST", home.M(`/tasks/${taskId}/supplies/add-to-list`), { items });
    const listed = () => integrationDb().selectFrom("lists_item").select(["name", "quantity"]).where("householdId", "=", home.id).orderBy("name").execute();

    it("RF-MAN-59 (a, d): añade cada consumible confirmado una vez, con su cantidad, a la lista de destino", async () => {
      expect((await h.ana.send("POST", home.M("/tasks"), { title: "X", dueDate: day(1), supplies: Array.from({ length: 11 }, (_, index) => `s${index}`) })).status).toBeGreaterThanOrEqual(400);
      const task = await create({ supplies: ["Sal", "Filtro"] });
      const added = ok(await add(h.ana, task.id, [{ text: "Sal", quantity: "2 sacos" }, { text: "Filtro 60×20" }]));
      expect(added.items).toMatchObject([{ text: "Sal", href: expect.stringContaining("/lists/") }, { text: "Filtro 60×20" }]);
      expect((await listed()).map((row) => row.name)).toEqual(["Filtro 60×20", "Sal"]);
      const states = await integrationDb().selectFrom("core_list_proposal").select("status").where("householdId", "=", home.id).execute();
      expect(states.map((row) => row.status)).toEqual(["ACCEPTED", "ACCEPTED"]);
    });

    it("RF-MAN-59 (d): si una falla no entra ninguna, y dos envíos a la vez no se bloquean entre sí", async () => {
      const task = await create({ supplies: ["Sal"] });
      expect((await add(h.ana, task.id, [{ text: "Sal" }, { text: "Filtro", listId: "inventada" }])).status).toBe(404);
      expect(await listed()).toHaveLength(0);
      expect(await integrationDb().selectFrom("core_list_proposal").select("id").where("householdId", "=", home.id).execute()).toHaveLength(0);
      const replies = await Promise.all([add(h.ana, task.id, [{ text: "A" }, { text: "B" }]), add(h.berta, task.id, [{ text: "B" }, { text: "A" }])]);
      expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    });

    describe("con dos listas de destino", () => {
      let listIds: string[];
      beforeEach(async () => {
        listIds = [];
        for (const name of ["Súper", "Ferretería"]) listIds.push(ok(await h.ana.send("POST", `/api/v1/households/${home.id}/lists/lists`, { name, kind: "SHOPPING" }), 201).id);
      });

      it("RF-MAN-59 (d): dos tareas que reparten a la vez en orden contrario entran las dos, sin esperarse entre sí", async () => {
        const tasks = [await create({ title: "Una" }), await create({ title: "Otra" })] as const;
        for (let round = 0; round < 4; round += 1) {
          const replies = await Promise.all([
            add(h.ana, tasks[0].id, [{ text: `a${round}`, listId: listIds[0] }, { text: `b${round}`, listId: listIds[1] }]),
            add(h.berta, tasks[1].id, [{ text: `c${round}`, listId: listIds[1] }, { text: `d${round}`, listId: listIds[0] }]),
          ]);
          expect(replies.map((reply) => reply.status), replies.map((reply) => reply.text).join("\n")).toEqual([200, 200]);
        }
        expect(await listed()).toHaveLength(16);
      });

      it("RF-MAN-59 (d): con otra persona escribiendo en la segunda lista, espera su turno y entra una sola vez", async () => {
        const task = await create({});
        let sent: Promise<Reply> | undefined;
        // Lo que hace cualquier escritura de Listas: su lista y, después, el hogar.
        await integrationDb()
          .transaction()
          .execute(async (trx) => {
            await trx.selectFrom("lists_list").select("id").where("id", "=", listIds[1] ?? "").forUpdate().execute();
            sent = add(h.ana, task.id, [{ text: "a", listId: listIds[0] }, { text: "b", listId: listIds[1] }]);
            await waitForLockWaiters(1);
            await trx.selectFrom("core_household").select("id").where("id", "=", home.id).forUpdate().execute();
          });
        const reply = await sent;
        expect(reply?.status, reply?.text).toBe(200);
        expect((await listed()).map((row) => row.name)).toEqual(["a", "b"]);
      });

      it("RF-MAN-59 (d): no tumba las altas normales de Listas que llegan a la vez", async () => {
        const task = await create({});
        for (let round = 0; round < 6; round += 1) {
          const replies = await Promise.all([
            add(h.ana, task.id, [{ text: `x${round}`, listId: listIds[1] }, { text: `y${round}`, listId: listIds[0] }]),
            ...[0, 1, 0, 1].map((index, n) => h.berta.send("POST", `/api/v1/households/${home.id}/lists/lists/${listIds[index]}/items`, { name: `leche ${round}-${n}` })),
          ]);
          expect(replies.map((reply) => reply.status < 300), replies.map((reply) => reply.text).join("\n")).toEqual([true, true, true, true, true]);
        }
      });
    });

    it("RF-MAN-59 (e): sin Listas activo, 409 LISTS_UNAVAILABLE", async () => {
      const task = await create({ supplies: ["Sal"] });
      ok(await h.ana.send("PUT", `/api/v1/households/${home.id}/modules/lists`, { enabled: false }));
      expect(await add(h.ana, task.id, [{ text: "Sal" }])).toMatchObject({ status: 409, json: { code: "LISTS_UNAVAILABLE" } });
    });
  });

  // ------------------------------------------------------------------ Lo que pide el inventario

  describe("con el elemento", () => {
    it("RF-MAN-08 y 11 (tareas): copiar conserva fecha, serie y turno, y retirar pausa las del viejo", async () => {
      const [old, fresh] = [await h.newAsset(home, "Vieja"), await h.newAsset(home, "Nueva")];
      const task = await create({ title: "Revisión", assetId: old, recurrence: yearly, assigneeMode: "ROTATION", rotationMemberIds: [home.ana, home.berta] });
      ok(await complete(h.ana, task.id, 0));
      await create({ title: "Puntual", assetId: old });
      const ctx = await h.contextOf(h.ana, home);
      await ctx.db.transaction(async (tx) => {
        await copyRecurringTasks(ctx, tx, old, fresh);
        await pauseTasksOfAsset(ctx, tx, old);
      });
      const [copy] = await integrationDb().selectFrom("maintenance_task").selectAll().where("assetId", "=", fresh).execute();
      expect(copy).toMatchObject({ title: "Revisión", nextDueDate: addToPlainDate(day(3), { years: 1 }), anchorDate: day(3), occurrenceSeq: 0, status: "ACTIVE" });
      expect(await h.turnOf(copy?.id ?? "")).toBe(home.berta);
      expect((await integrationDb().selectFrom("maintenance_task").select("status").where("assetId", "=", old).execute()).map((row) => row.status)).toEqual(["PAUSED", "PAUSED"]);
      expect((await h.reminders(task.id)).at(-1)?.status).toBe("CANCELLED");
    });

    it("RF-MAN-11 (c): si se acababa de marcar desde los recordatorios, la copia ya va por la siguiente vez", async () => {
      const [old, fresh] = [await h.newAsset(home, "Vieja"), await h.newAsset(home, "Nueva")];
      const task = await create({ title: "Revisión", assetId: old, recurrence: yearly });
      const reminder = (await h.reminders(task.id)).at(-1);
      ok(await h.ana.send("POST", `/api/v1/households/${home.id}/reminders/${reminder?.id}/complete`, {}));
      const ctx = await h.contextOf(h.ana, home);
      await ctx.db.transaction((tx) => copyRecurringTasks(ctx, tx, old, fresh));
      const [copy] = await integrationDb().selectFrom("maintenance_task").selectAll().where("assetId", "=", fresh).execute();
      expect(copy?.nextDueDate).toBe(addToPlainDate(day(3), { years: 1 }));
    });

    it("RF-MAN-10 (tareas): mover el elemento de vivienda se las lleva, y no se reanuda la de uno retirado", async () => {
      const beach = ok(await h.ana.send("POST", home.M("/properties"), { name: "Playa", kind: "SECOND_RESIDENCE" }), 201);
      const asset = await h.newAsset(home, "Nevera");
      const task = await create({ assetId: asset });
      const ctx = await h.contextOf(h.ana, home);
      await integrationDb().updateTable("maintenance_asset").set({ propertyId: beach.id }).where("id", "=", asset).execute();
      await ctx.db.transaction((tx) => moveTasksOfAsset(ctx, tx, asset, beach.id));
      expect(await getTask(ctx, { householdId: home.id, taskId: task.id }, h.t)).toMatchObject({ propertyName: "Playa", assetName: "Nevera" });
      await ctx.db.transaction((tx) => pauseTasksOfAsset(ctx, tx, asset));
      await integrationDb().updateTable("maintenance_asset").set({ status: "RETIRED", retiredOn: today }).where("id", "=", asset).execute();
      await expect(resumeTask(ctx, { householdId: home.id, taskId: task.id, dueDate: day(5) }, h.t)).rejects.toMatchObject({ code: "ASSET_RETIRED" });
      await expect(skipTask(ctx, { householdId: home.id, taskId: task.id, occurrenceSeq: 0 }, h.t)).rejects.toMatchObject({ code: "TASK_NOT_ACTIVE" });
    });
  });
});
