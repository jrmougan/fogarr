import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CareTask, LogCareInput } from "@fogarr/module-pets/domain/types";
import { MAX_CARE_TASKS } from "@fogarr/module-pets/domain/care-schedule";
import { createId } from "@fogarr/core/lib/ids";
import { completeReminder, lockSeries, scanReminders, skipReminder } from "@/core/reminders";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { logCare, undoCare } from "@/modules/pets/server/care-logs.service";
import { lockCareTask, stopCare } from "@/modules/pets/server/care-reminders";
import { createCareTask, getCareTask, listCareTasks, removeCareTask, updateCareTask } from "@/modules/pets/server/care-tasks.service";
import { refreshPet, stopPet } from "@/modules/pets/server/reminders-sync";
import { sweepMedications } from "@/modules/pets/server/sweep.job";
import { getToday } from "@/modules/pets/server/today.service";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";

// Rutinas de cuidado: series, asignación, marcas y «Hoy» (docs/spec/04-mascotas.md, apartado 3.8), contra
// PostgreSQL REAL y con el trabajo de verdad del núcleo. Fechas FIJAS de 2027: el 4 y el 11 de enero son lunes.

type Create = Omit<Parameters<typeof createCareTask>[1], "householdId">;
type Update = Omit<Parameters<typeof updateCareTask>[1], "householdId" | "careTaskId">;
const at = (iso: string) => new Date(iso);
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

describe.skipIf(!integrationDatabaseAvailable())("mascotas: rutinas (PostgreSQL)", () => {
  let h: PetsHarness;
  let home: Home;
  let pet: string;

  beforeAll(async () => {
    h = await startPetsHarness("fogarr_pets_care");
  });
  afterAll(async () => h?.stop());
  beforeEach(async () => {
    // El trabajo del núcleo pasa por todos los hogares: los de las pruebas anteriores, fuera.
    await integrationDb().updateTable("core_household").set({ status: "ARCHIVED" }).where("type", "<>", "PERSONAL").execute();
    home = await h.newHome();
    pet = await h.newPet(home);
  });

  const scan = (now: string) => scanReminders({ now: at(now) });
  const sweep = (now: string) => sweepMedications({}, { now: at(now), signal: new AbortController().signal } as Parameters<typeof sweepMedications>[1]);
  const create = async (now: string, input: Partial<Create> = {}, user: User = h.ana): Promise<CareTask> =>
    createCareTask(await h.contextOf(user, home, at(now)), { householdId: home.id, petId: pet, kind: "WALK", title: "Paseo", daysOfWeek: EVERY_DAY, timesOfDay: ["08:00"], ...input }, h.t);
  const update = async (now: string, careTaskId: string, input: Update, user: User = h.ana) => updateCareTask(await h.contextOf(user, home, at(now)), { householdId: home.id, careTaskId, ...input }, h.t);
  const remove = async (now: string, careTaskId: string, user: User = h.ana) => removeCareTask(await h.contextOf(user, home, at(now)), { householdId: home.id, careTaskId }, h.t);
  const log = async (now: string, input: Partial<LogCareInput>, user: User = h.carlos) => logCare(await h.contextOf(user, home, at(now)), { householdId: home.id, status: "DONE", ...input }, h.t);
  const undo = async (now: string, careLogId: string, user: User = h.carlos) => undoCare(await h.contextOf(user, home, at(now)), { householdId: home.id, careLogId }, h.t);
  const today = async (now: string, input: { date?: string; petId?: string } = {}, user: User = h.ana) => getToday(await h.contextOf(user, home, at(now)), { householdId: home.id, ...input } as Parameters<typeof getToday>[1], h.t);

  const series = async (careTaskId: string, statuses?: string[]) =>
    (await h.reminders("careTask", careTaskId))
      .filter((row) => (statuses ? statuses.includes(row.status) : row.status !== "CANCELLED"))
      .sort((a, b) => Number(a.dueAt) - Number(b.dueAt))
      .map((row) => `${row.status} ${row.dueAt?.toISOString()}`);
  const pending = async (careTaskId: string) => (await h.reminders("careTask", careTaskId)).filter((row) => row.status === "PENDING").sort((a, b) => Number(a.dueAt) - Number(b.dueAt));
  const logs = () => integrationDb().selectFrom("pets_care_log").selectAll().where("householdId", "=", home.id).where("undoneAt", "is", null).orderBy("forDate").orderBy("slot").execute();
  const notices = async (memberId = home.ana) =>
    (await integrationDb().selectFrom("core_notification").select(["type", "params", "recipientMemberId"]).where("householdId", "=", home.id).where("type", "like", "core.reminder.%").execute())
      .filter((row) => row.recipientMemberId === memberId)
      .map((row) => `${row.type.slice("core.reminder.".length)} ${new Date((row.params as { due: number }).due).toISOString().slice(0, 16)}`)
      .sort((a, b) => a.slice(-16).localeCompare(b.slice(-16)) || a.localeCompare(b));
  const snapshot = async () => ({
    reminders: await integrationDb().selectFrom("core_reminder").selectAll().where("householdId", "=", home.id).orderBy("id").execute(),
    assignees: await integrationDb().selectFrom("core_reminder_assignee").selectAll().where("householdId", "=", home.id).orderBy("reminderId").orderBy("memberId").execute(),
    rotations: await integrationDb().selectFrom("core_rotation").selectAll().where("householdId", "=", home.id).orderBy("id").execute(),
    tasks: await integrationDb().selectFrom("pets_care_task").selectAll().where("householdId", "=", home.id).orderBy("id").execute(),
    logs: await logs(),
    outbox: (await h.outbox(home)).length,
    notices: await integrationDb().selectFrom("core_notification").select("id").where("householdId", "=", home.id).orderBy("id").execute(),
  });
  const failure = async (work: Promise<unknown>) => (await work.then(() => null, (reason: unknown) => reason)) as { code?: string; data?: Record<string, unknown> } | null;
  const leave = (memberId: string, status: "LEFT" | "ACTIVE" = "LEFT") => integrationDb().updateTable("core_member").set({ status }).where("id", "=", memberId).execute();
  const deliverLeft = async (memberId: string, now: string) =>
    h.deliverRow(home, { id: createId(), event: "core.member.left", payload: { memberId }, actorKind: "user", actorMemberId: null, occurredAt: at(now) }, at(now));

  // ------------------------------------------------------------------ Series

  it("RF-MAS-100 a, c y e: una serie semanal por hora, oculta de la agenda salvo que se pida, con el título de la rutina", async () => {
    const own = await create("2027-01-04T06:00:00Z", { daysOfWeek: [3, 1], timesOfDay: ["20:00", "08:00"], notifyAfterMinutes: 30 });
    expect(own).toMatchObject({ petName: "Nube", daysOfWeek: [1, 3], timesOfDay: ["08:00", "20:00"], assignment: "ANYONE", assigneeMemberIds: [], rotation: null, isActive: true, showInCalendar: false });
    const reminders = await pending(own.id);
    expect(reminders.map((row) => [row.dedupeKey, row.dueAt?.toISOString()])).toEqual([
      [`pets:care:${own.id}:08:00`, "2027-01-04T07:00:00.000Z"],
      [`pets:care:${own.id}:20:00`, "2027-01-04T19:00:00.000Z"],
    ]);
    expect(reminders[0]).toMatchObject({ kind: "pets.care.routine", missedPolicy: "SKIP", leadTimes: [], overdueNotifyMinutes: 30, showInCalendar: false, titleKey: "pets.reminder.routine", titleParams: { pet: "Nube", routine: "Paseo" } });
    expect(await update("2027-01-04T06:01:00Z", own.id, { showInCalendar: true })).toMatchObject({ showInCalendar: true });
    expect((await pending(own.id)).every((row) => row.showInCalendar)).toBe(true);
  });

  it("RF-MAS-100 c y f: cambiar días y horas actualiza las series sin duplicar; desactivar y reactivar, también; borrar conserva lo hecho", async () => {
    const own = await create("2027-01-04T06:00:00Z", { timesOfDay: ["08:00", "20:00"] });
    await log("2027-01-04T07:05:00Z", { careTaskId: own.id, slot: "08:00" });
    await update("2027-01-04T10:00:00Z", own.id, { timesOfDay: ["08:00", "21:00"], daysOfWeek: [1, 2] });
    expect(await series(own.id)).toEqual(["DONE 2027-01-04T07:00:00.000Z", "PENDING 2027-01-04T20:00:00.000Z", "PENDING 2027-01-05T07:00:00.000Z"]);
    // Una hora que vuelve el mismo día en que ya se hizo no se repite.
    await update("2027-01-04T06:30:00Z", own.id, { timesOfDay: ["21:00"] });
    await update("2027-01-04T06:31:00Z", own.id, { timesOfDay: ["08:00", "21:00"] });
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-04T20:00:00.000Z", "PENDING 2027-01-05T07:00:00.000Z"]);
    expect(await update("2027-01-04T10:01:00Z", own.id, { isActive: false })).toMatchObject({ isActive: false });
    expect(await series(own.id, ["PENDING"])).toEqual([]);
    expect((await today("2027-01-04T10:02:00Z")).items.map((item) => `${item.time} ${item.status}`)).toEqual(["08:00 DONE"]);
    await update("2027-01-04T10:03:00Z", own.id, { isActive: true });
    expect(await series(own.id, ["PENDING"])).toHaveLength(2);
    await remove("2027-01-04T10:04:00Z", own.id);
    expect(await series(own.id, ["PENDING"])).toEqual([]);
    expect(await logs()).toMatchObject([{ careTaskId: null, title: "Paseo", kind: "WALK", loggedByMemberId: home.carlos, forDate: "2027-01-04", slot: "08:00" }]);
    expect(await failure(getCareTask(await h.contextOf(h.ana, home), { householdId: home.id, careTaskId: own.id }, h.t))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("RF-MAS-100 d y RF-MAS-104: sin marcar no se acumulan, avisan una vez a su hora y otra pasado el margen; marcada antes, ninguna", async () => {
    const own = await create("2027-01-04T06:00:00Z", { notifyAfterMinutes: 30 });
    for (const now of ["2027-01-04T07:01:00Z", "2027-01-04T07:06:00Z"]) await scan(now);
    expect(await notices()).toEqual(["due 2027-01-04T08:00"]);
    for (const now of ["2027-01-04T07:31:00Z", "2027-01-04T07:36:00Z"]) await scan(now);
    // El segundo es el del margen: el núcleo lo manda con el mismo tipo.
    expect(await notices()).toEqual(["due 2027-01-04T08:00", "due 2027-01-04T08:00"]);
    await scan("2027-01-05T07:01:00Z");
    expect(await series(own.id)).toEqual(["SKIPPED 2027-01-04T07:00:00.000Z", "PENDING 2027-01-05T07:00:00.000Z"]);
    await log("2027-01-05T07:10:00Z", { careTaskId: own.id, slot: "08:00" });
    await scan("2027-01-05T07:31:00Z");
    expect(await notices()).toEqual(["due 2027-01-04T08:00", "due 2027-01-04T08:00", "due 2027-01-05T08:00"]);
    // Omitida sola: no es de nadie, y el evento tampoco deja registro.
    await h.deliver(home, at("2027-01-05T07:40:00Z"));
    expect(await logs()).toHaveLength(1);
  });

  it("RNF-MAS-12 (rutinas): guardar lo mismo o repetir el repaso no escribe ni reasigna nada", async () => {
    await create("2027-01-04T06:00:00Z", { petId: null, title: "Agua", kind: "FEEDING" });
    const turns = await create("2027-01-04T06:00:00Z", { assignment: "ROTATION", rotation: { mode: "DAY", anchorDate: "2027-01-04", memberIds: [home.ana, home.eva] } });
    await create("2027-01-04T06:00:00Z", { assignment: "FIXED", assigneeMemberIds: [home.carlos] });
    await scan("2027-01-04T07:01:00Z");
    const before = await snapshot();
    await sweep("2027-01-04T07:02:00Z");
    await update("2027-01-04T07:03:00Z", turns.id, { title: "Paseo", timesOfDay: ["08:00"], assignment: "ROTATION", rotation: { mode: "DAY", anchorDate: "2027-01-04", memberIds: [home.ana, home.eva] } });
    expect(await snapshot()).toEqual(before);
  });

  it("RNF-MAS-13 (rutinas): no caben más de cien en un hogar, tampoco creándolas a la vez", async () => {
    await integrationDb()
      .insertInto("pets_care_task")
      .values(Array.from({ length: MAX_CARE_TASKS - 1 }, (_, i) => ({ id: createId(), householdId: home.id, kind: "OTHER" as const, title: `Rutina ${i}`, daysOfWeek: [1], timesOfDay: ["10:00"], isActive: false })))
      .execute();
    const results = await Promise.allSettled([create("2027-01-04T06:00:00Z"), create("2027-01-04T06:00:00Z")]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const page = await listCareTasks(await h.contextOf(h.eva, home), { householdId: home.id, petId: pet }, h.t);
    expect(page.items).toMatchObject([{ title: "Paseo", canUpdate: false, canDelete: false }]);
  });

  // ------------------------------------------------------------------ Asignación

  it("RF-MAS-101 a, c y d: fija a uno o varios, también sin cuenta; quien no es miembro activo, o nadie, 422", async () => {
    const noAccount = await h.join(home.id, null, "MEMBER", "Abuela");
    const own = await create("2027-01-04T06:00:00Z", { assignment: "FIXED", assigneeMemberIds: [home.carlos, noAccount] });
    expect([...own.assigneeMemberIds].sort()).toEqual([home.carlos, noAccount].sort());
    expect([...((await pending(own.id))[0]?.assignees ?? [])].sort()).toEqual([home.carlos, noAccount].sort());
    await scan("2027-01-04T07:01:00Z");
    expect(await notices(home.carlos)).toEqual(["due 2027-01-04T08:00"]);
    expect(await notices(home.ana)).toEqual([]);
    const elsewhere = await h.newHome();
    for (const input of [{ assignment: "FIXED" as const }, { assignment: "FIXED" as const, assigneeMemberIds: [] }, { assignment: "FIXED" as const, assigneeMemberIds: [elsewhere.berta] }]) {
      expect(await failure(create("2027-01-04T06:00:00Z", input))).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "assigneeMemberIds" } });
    }
    expect(await failure(create("2027-01-04T06:00:00Z", { assignment: "ROTATION" }))).toMatchObject({ data: { field: "rotation" } });
    expect(await failure(create("2027-01-04T06:00:00Z", { assignment: "ANYONE", assigneeMemberIds: [home.ana] }))).toMatchObject({ data: { field: "assigneeMemberIds" } });
  });

  it("RF-MAS-101 b: por turnos, la persona sale de la fecha, la comparten todas las horas y no depende de lo que se hizo antes", async () => {
    const own = await create("2027-01-04T06:00:00Z", { timesOfDay: ["08:00", "20:00"], assignment: "ROTATION", rotation: { mode: "DAY", anchorDate: "2027-01-04", memberIds: [home.ana, home.berta, home.carlos] } });
    expect(own.rotation).toEqual({ mode: "DAY", anchorDate: "2027-01-04", memberIds: [home.ana, home.berta, home.carlos] });
    expect((await pending(own.id)).map((row) => row.assignees)).toEqual([[home.ana], [home.ana]]);
    // «Hoy» de otro día dice lo que dirá el recordatorio.
    const tomorrow = await today("2027-01-04T06:01:00Z", { date: "2027-01-05" });
    expect(tomorrow.items.map((item) => item.assigneeMemberIds)).toEqual([[home.berta], [home.berta]]);
    await log("2027-01-04T07:02:00Z", { careTaskId: own.id, slot: "08:00" }, h.eva);
    expect((await pending(own.id)).map((row) => row.assignees)).toEqual([[home.ana], [home.berta]]);
    // Nadie marcó la de las 20:00: al día siguiente le sigue tocando a Berta.
    await scan("2027-01-05T19:01:00Z");
    expect((await pending(own.id)).map((row) => [row.dueAt?.toISOString(), row.assignees[0]])).toEqual([
      ["2027-01-05T07:00:00.000Z", home.berta],
      ["2027-01-05T19:00:00.000Z", home.berta],
    ]);
  });

  it("RF-MAS-101: cambiar de turnos a fija, a libre y otra vez a turnos quita lo anterior", async () => {
    const own = await create("2027-01-04T06:00:00Z", { assignment: "ROTATION", rotation: { mode: "WEEK", anchorDate: "2027-01-04", memberIds: [home.ana, home.berta] } });
    const rotations = () => integrationDb().selectFrom("core_rotation").select("id").where("householdId", "=", home.id).execute();
    expect(await rotations()).toHaveLength(1);
    expect(await update("2027-01-04T06:01:00Z", own.id, { assignment: "FIXED", assigneeMemberIds: [home.eva] })).toMatchObject({ assignment: "FIXED", assigneeMemberIds: [home.eva], rotation: null });
    expect(await rotations()).toEqual([]);
    expect((await pending(own.id)).map((row) => row.assignees)).toEqual([[home.eva]]);
    expect(await update("2027-01-04T06:02:00Z", own.id, { assignment: "ANYONE" })).toMatchObject({ assignment: "ANYONE", assigneeMemberIds: [] });
    expect((await pending(own.id)).map((row) => row.assignees)).toEqual([[]]);
    await update("2027-01-04T06:03:00Z", own.id, { assignment: "ROTATION", rotation: { mode: "DAY", anchorDate: "2027-01-04", memberIds: [home.carlos] } });
    expect((await pending(own.id)).map((row) => row.assignees)).toEqual([[home.carlos]]);
    await remove("2027-01-04T06:04:00Z", own.id);
    expect(await rotations()).toEqual([]);
  });

  it("RF-MAS-105: quien se va deja de ser asignado; la que se queda sin nadie pasa a cualquiera y se avisa una vez a OWNER y ADMIN", async () => {
    const shared = await create("2027-01-04T06:00:00Z", { title: "Paseo", assignment: "FIXED", assigneeMemberIds: [home.carlos, home.eva] });
    const alone = await create("2027-01-04T06:00:00Z", { title: "Baño", kind: "GROOMING", assignment: "FIXED", assigneeMemberIds: [home.carlos] });
    await integrationDb().updateTable("pets_pet").set({ primaryCarerMemberId: home.carlos }).where("id", "=", pet).execute();
    await leave(home.carlos);
    // Había vuelto: no se toca.
    await leave(home.carlos, "ACTIVE");
    const before = await snapshot();
    await deliverLeft(home.carlos, "2027-01-04T06:09:00Z");
    expect(await snapshot()).toEqual(before);
    await leave(home.carlos);
    for (let i = 0; i < 2; i += 1) await deliverLeft(home.carlos, "2027-01-04T06:10:00Z");
    await sweep("2027-01-04T06:11:00Z");
    const read = async (id: string) => getCareTask(await h.contextOf(h.ana, home), { householdId: home.id, careTaskId: id }, h.t);
    expect(await read(shared.id)).toMatchObject({ assignment: "FIXED", assigneeMemberIds: [home.eva] });
    expect(await read(alone.id)).toMatchObject({ assignment: "ANYONE", assigneeMemberIds: [] });
    expect((await pending(shared.id))[0]?.assignees).toEqual([home.eva]);
    expect((await pending(alone.id))[0]?.assignees).toEqual([]);
    const sent = await h.notices(home, "pets.care.unassigned");
    expect(sent.map((row) => row.recipientMemberId).sort()).toEqual([home.ana, home.berta].sort());
    expect((await integrationDb().selectFrom("pets_pet").select("primaryCarerMemberId").where("id", "=", pet).executeTakeFirstOrThrow()).primaryCarerMemberId).toBeNull();
    const inbox = await h.ana.send("GET", `/api/v1/households/${home.id}/notifications`);
    expect(inbox.json.items).toContainEqual(expect.objectContaining({ title: "Rutina sin responsable", body: "Baño ha quedado sin asignar" }));
  });

  it("RF-MAS-105: el repaso recoge a quien se fue sin que llegara su evento", async () => {
    const own = await create("2027-01-04T06:00:00Z", { assignment: "FIXED", assigneeMemberIds: [home.carlos] });
    await leave(home.carlos);
    for (const now of ["2027-01-04T06:11:00Z", "2027-01-04T06:12:00Z"]) await sweep(now);
    expect(await getCareTask(await h.contextOf(h.ana, home), { householdId: home.id, careTaskId: own.id }, h.t)).toMatchObject({ assignment: "ANYONE" });
    expect(await h.notices(home, "pets.care.unassigned")).toHaveLength(2);
  });

  // ------------------------------------------------------------------ Marcar

  it("RF-MAS-102 b y c y RNF-MAS-03: tres personas a la vez dejan una sola fila, las tres ven quién fue y sale una sola siguiente", async () => {
    const own = await create("2027-01-04T06:00:00Z");
    for (let day = 4; day <= 11; day += 1) {
      const forDate = `2027-01-${String(day).padStart(2, "0")}`;
      const now = `${forDate}T07:03:00Z`;
      const mark = { careTaskId: own.id, forDate, slot: "08:00" } as Partial<LogCareInput>;
      const replies = await Promise.all([log(now, mark, h.ana), log(now, { ...mark, status: "SKIPPED" }, h.eva), log(now, mark, h.carlos), scan(now)]);
      const logged = replies.slice(0, 3) as Awaited<ReturnType<typeof log>>[];
      expect(logged.filter((reply) => !reply.alreadyLogged)).toHaveLength(1);
      expect(new Set(logged.map((reply) => `${reply.id} ${reply.loggedByMemberId} ${reply.status}`)).size).toBe(1);
      expect(await series(own.id, ["PENDING"])).toEqual([`PENDING 2027-01-${String(day + 1).padStart(2, "0")}T07:00:00.000Z`]);
    }
    expect(await logs()).toHaveLength(8);
  });

  it("RF-MAS-102 b y RNF-MAS-03: marcar la de ayer a la vez que el núcleo la omite no pierde la de hoy ni la avisa dos veces", async () => {
    const own = await create("2027-01-04T06:00:00Z");
    for (let day = 5; day <= 11; day += 1) {
      const [yesterday, date] = [day - 1, day].map((value) => `2027-01-${String(value).padStart(2, "0")}`) as [string, string];
      const now = `${date}T07:00:30Z`;
      await Promise.all([log(now, { careTaskId: own.id, forDate: yesterday, slot: "08:00" } as Partial<LogCareInput>), scan(now)]);
      await scan(`${date}T07:05:00Z`);
      await h.deliver(home, at(`${date}T07:06:00Z`));
      expect(await series(own.id, ["PENDING"])).toEqual([`PENDING ${date}T07:00:00.000Z`]);
      expect((await notices()).filter((notice) => notice === `due ${date}T08:00`)).toHaveLength(1);
    }
    expect((await logs()).map((row) => [row.forDate, row.status, row.loggedByMemberId])).toEqual([4, 5, 6, 7, 8, 9, 10].map((day) => [`2027-01-${String(day).padStart(2, "0")}`, "DONE", home.carlos]));
  });

  it("RF-MAS-102 b: desmarcar borra la fila, se vuelve a ver sin marcar y ya no avisa; la de otro no la quita un LIMITED", async () => {
    const own = await create("2027-01-04T06:00:00Z", { notifyAfterMinutes: 30 });
    const marked = await log("2027-01-04T06:50:00Z", { careTaskId: own.id, slot: "08:00" });
    expect(await failure(undo("2027-01-04T06:51:00Z", marked.id, h.eva))).toMatchObject({ code: "FORBIDDEN" });
    await undo("2027-01-04T06:51:00Z", marked.id, h.berta);
    await h.deliver(home, at("2027-01-04T06:52:00Z"));
    await sweep("2027-01-04T06:53:00Z");
    for (const now of ["2027-01-04T07:01:00Z", "2027-01-04T07:40:00Z"]) await scan(now);
    expect(await notices()).toEqual([]);
    expect((await today("2027-01-04T07:41:00Z")).items).toMatchObject([{ status: "LATE", log: null }]);
    // Se puede volver a marcar, y es de quien lo hace ahora.
    expect(await log("2027-01-04T07:42:00Z", { careTaskId: own.id, slot: "08:00" }, h.eva)).toMatchObject({ alreadyLogged: false, loggedByMemberId: home.eva });
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-05T07:00:00.000Z"]);
  });

  it("RF-MAS-102 e: completarla u omitirla desde los recordatorios crea la misma fila una sola vez, con quien lo hizo", async () => {
    const own = await create("2027-01-04T06:00:00Z", { timesOfDay: ["08:00", "20:00"] });
    const [morning, night] = await pending(own.id);
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-04T07:03:00Z")), { reminderId: String(morning?.id) }, { translate: h.t });
    await skipReminder(await h.contextOf(h.berta, home, at("2027-01-04T19:03:00Z")), String(night?.id), { translate: h.t });
    const events = (await h.outbox(home)).filter((row) => row.event.startsWith("core.reminder."));
    for (const row of [...events].reverse().concat(events)) await h.deliverRow(home, row, at("2027-01-04T19:04:00Z"));
    expect(await logs()).toMatchObject([
      { careTaskId: own.id, title: "Paseo", petId: pet, forDate: "2027-01-04", slot: "08:00", status: "DONE", loggedByMemberId: home.eva, loggedAt: at("2027-01-04T07:03:00Z") },
      { careTaskId: own.id, forDate: "2027-01-04", slot: "20:00", status: "SKIPPED", loggedByMemberId: home.berta },
    ]);
    expect(await log("2027-01-04T19:05:00Z", { careTaskId: own.id, slot: "08:00" })).toMatchObject({ alreadyLogged: true, loggedByMemberId: home.eva });
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-05T07:00:00.000Z", "PENDING 2027-01-05T19:00:00.000Z"]);
  });

  it("RF-MAS-102: marcada la de mañana con la de hoy sin marcar, no avisa mañana; más allá de mañana o una hora que no es suya, 422", async () => {
    const own = await create("2027-01-04T06:00:00Z", { daysOfWeek: [1, 2, 4] });
    await scan("2027-01-04T07:01:00Z");
    await log("2027-01-04T20:00:00Z", { careTaskId: own.id, forDate: "2027-01-05", slot: "08:00" } as Partial<LogCareInput>);
    await scan("2027-01-05T07:01:00Z");
    expect(await notices()).toEqual(["due 2027-01-04T08:00"]);
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-07T07:00:00.000Z"]);
    const now = "2027-01-05T08:00:00Z";
    expect(await failure(log(now, { careTaskId: own.id, forDate: "2027-01-07", slot: "08:00" } as Partial<LogCareInput>))).toMatchObject({ data: { field: "forDate" } });
    expect(await failure(log(now, { careTaskId: own.id, forDate: "2027-01-06", slot: "08:00" } as Partial<LogCareInput>))).toMatchObject({ data: { field: "forDate" } });
    expect(await failure(log(now, { careTaskId: own.id, slot: "09:00" }))).toMatchObject({ data: { field: "slot" } });
    expect(await failure(log(now, { careTaskId: own.id }))).toMatchObject({ data: { field: "slot" } });
    expect(await failure(log(now, { careTaskId: createId(), slot: "08:00" }))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("RF-MAS-102 f (servidor): el mismo id repite la misma fila; con otra ocurrencia, 409", async () => {
    const own = await create("2027-01-04T06:00:00Z", { timesOfDay: ["08:00", "20:00"] });
    const id = createId();
    const first = await log("2027-01-04T07:01:00Z", { id, careTaskId: own.id, slot: "08:00" });
    expect(await log("2027-01-04T07:02:00Z", { id, careTaskId: own.id, slot: "08:00" })).toEqual(first);
    expect(await failure(log("2027-01-04T07:02:00Z", { id, careTaskId: own.id, slot: "20:00" }))).toMatchObject({ data: { reason: "log-id-reused" } });
    expect(await log("2027-01-04T07:03:00Z", { id: createId(), careTaskId: own.id, slot: "08:00" }, h.eva)).toMatchObject({ id, alreadyLogged: true, loggedByMemberId: home.carlos });
  });

  it("RF-MAS-103: un cuidado suelto se apunta con su hora y su nota, sale en «Hoy» y necesita su tipo", async () => {
    expect(await failure(log("2027-01-04T10:00:00Z", { petId: pet }))).toMatchObject({ data: { field: "kind" } });
    await log("2027-01-04T10:00:00Z", { petId: pet, kind: "WALK", title: "Paseo extra", notes: "Media hora", loggedAt: "2027-01-04T09:30:00Z" });
    await log("2027-01-04T10:00:00Z", { petId: pet, kind: "GROOMING" }, h.eva);
    const view = await today("2027-01-04T10:01:00Z");
    expect(view.items).toMatchObject([
      { kind: "EXTRA", title: "Paseo extra", petName: "Nube", time: "10:30", status: "DONE", log: { notes: "Media hora", loggedByMemberId: home.carlos } },
      { kind: "EXTRA", title: h.t("pets.careTaskKind.GROOMING"), time: "11:00" },
    ]);
    const elsewhere = await h.newHome();
    const foreign = await h.newPet(elsewhere);
    expect(await failure(log("2027-01-04T10:00:00Z", { petId: foreign, kind: "WALK" }))).toMatchObject({ code: "NOT_FOUND" });
  });

  // ------------------------------------------------------------------ Hoy

  it("RF-MAS-102 a: «Hoy» junta rutinas de una mascota y de todas, con su hora, a quién le toca y su estado; sin horas anteriores al alta", async () => {
    await create("2027-01-04T12:00:00Z", { timesOfDay: ["08:00", "20:00"], assignment: "FIXED", assigneeMemberIds: [home.eva] });
    const shared = await create("2027-01-04T12:00:00Z", { petId: null, kind: "FEEDING", title: "Comida", timesOfDay: ["19:00"] });
    await create("2027-01-04T12:00:00Z", { title: "Solo martes", daysOfWeek: [2] });
    const view = await today("2027-01-04T18:30:00Z", {}, h.eva);
    expect(view.date).toBe("2027-01-04");
    expect(view.items.map((item) => [item.time, item.title, item.petName, item.status, item.assigneeMemberIds])).toEqual([
      ["19:00", "Comida", null, "LATE", []],
      ["20:00", "Paseo", "Nube", "PENDING", [home.eva]],
    ]);
    expect(view.items[0]).toMatchObject({ id: `routine:${shared.id}:2027-01-04:19:00`, careTaskId: shared.id, kind: "ROUTINE" });
    expect((await today("2027-01-04T18:30:00Z", { date: "2027-01-05" })).items.map((item) => item.title).sort()).toEqual(["Comida", "Paseo", "Paseo", "Solo martes"]);
  });

  it("RF-MAS-07 (rutinas): al dejar de cuidar a la mascota sus rutinas dejan de avisar, y las de todas, cuando no queda ninguna", async () => {
    const own = await create("2027-01-04T06:00:00Z");
    const shared = await create("2027-01-04T06:00:00Z", { petId: null, title: "Agua", kind: "FEEDING" });
    await integrationDb().updateTable("pets_pet").set({ status: "REHOMED" }).where("id", "=", pet).execute();
    const source = h.source(home, at("2027-01-04T06:10:00Z"));
    await source.db.transaction((tx) => stopCare({ ...source, db: tx }, pet));
    expect(await series(own.id, ["PENDING"])).toEqual([]);
    expect(await series(own.id, ["PENDING"])).toEqual([]);
    expect((await today("2027-01-04T06:11:00Z")).items).toEqual([]);
    expect(await failure(create("2027-01-04T06:12:00Z"))).toMatchObject({ code: "PET_NOT_ACTIVE" });
    // Con otra mascota en casa, las de todas vuelven.
    await h.newPet(home, { name: "Trufa" });
    await sweep("2027-01-04T06:13:00Z");
    expect(await series(shared.id, ["PENDING"])).toHaveLength(1);
  });

  it("RNF-MAS-05 (rutinas): a las 08:00 sigue avisando a las 08:00 tras los dos cambios, y la hora que se salta se recupera al día siguiente", async () => {
    const own = await create("2027-03-27T06:00:00Z", { timesOfDay: ["08:00"] });
    await log("2027-03-27T07:01:00Z", { careTaskId: own.id, slot: "08:00" });
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-03-28T06:00:00.000Z"]);
    const night = await create("2027-03-27T12:00:00Z", { timesOfDay: ["02:30"] });
    expect(await series(night.id, ["PENDING"])).toEqual(["PENDING 2027-03-28T01:30:00.000Z"]);
    await log("2027-03-28T01:35:00Z", { careTaskId: night.id, slot: "02:30" });
    expect(await series(night.id, ["PENDING"])).toEqual(["PENDING 2027-03-29T00:30:00.000Z"]);
    const autumn = await create("2027-10-30T05:00:00Z");
    await log("2027-10-30T06:01:00Z", { careTaskId: autumn.id, slot: "08:00" });
    expect(await series(autumn.id, ["PENDING"])).toEqual(["PENDING 2027-10-31T07:00:00.000Z"]);
  });

  // ------------------------------------------------------------------ Permisos y repaso

  it("RNF-MAS-01 y RNF-MAS-02 (rutinas): un LIMITED las ve y las marca pero no las gestiona; otro hogar no las encuentra", async () => {
    const own = await create("2027-01-04T06:00:00Z");
    expect(await failure(create("2027-01-04T06:00:00Z", {}, h.eva))).toMatchObject({ code: "FORBIDDEN" });
    expect(await failure(update("2027-01-04T06:00:00Z", own.id, { title: "Otra" }, h.eva))).toMatchObject({ code: "FORBIDDEN" });
    expect(await failure(remove("2027-01-04T06:00:00Z", own.id, h.eva))).toMatchObject({ code: "FORBIDDEN" });
    await log("2027-01-04T07:00:00Z", { careTaskId: own.id, slot: "08:00" }, h.eva);
    const elsewhere = await h.newHome();
    const foreign = await h.contextOf(h.ana, elsewhere, at("2027-01-04T07:00:00Z"));
    expect(await failure(updateCareTask(foreign, { householdId: elsewhere.id, careTaskId: own.id, title: "Otra" }, h.t))).toMatchObject({ code: "NOT_FOUND" });
    expect(await failure(removeCareTask(foreign, { householdId: elsewhere.id, careTaskId: own.id }, h.t))).toMatchObject({ code: "NOT_FOUND" });
    expect(await failure(logCare(foreign, { householdId: elsewhere.id, careTaskId: own.id, slot: "08:00", status: "DONE" }, h.t))).toMatchObject({ code: "NOT_FOUND" });
    expect(await failure(update("2027-01-04T07:01:00Z", own.id, { petId: createId() }))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("RNF-MAS-12 (rutinas): lo completado justo antes de desactivar el módulo se recupera al volver a activarlo, y desmarcarlo después no lo trae de vuelta otro día", async () => {
    const own = await create("2027-01-04T06:00:00Z");
    const [morning] = await pending(own.id);
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-04T07:03:00Z")), { reminderId: String(morning?.id) }, { translate: h.t });
    await integrationDb().deleteFrom("core_event_outbox").where("householdId", "=", home.id).execute();
    await integrationDb().updateTable("core_household_module").set({ disabledAt: at("2027-01-04T07:04:00Z"), enabledAt: at("2027-01-04T20:00:00Z") }).where("householdId", "=", home.id).where("moduleId", "=", "pets").execute();
    await sweep("2027-01-05T02:30:00Z");
    const [row] = await logs();
    expect(row).toMatchObject({ careTaskId: own.id, forDate: "2027-01-04", slot: "08:00", status: "DONE", loggedByMemberId: home.eva });
    await undo("2027-01-05T08:00:00Z", String(row?.id));
    await sweep("2027-01-06T02:30:00Z");
    expect(await logs()).toEqual([]);
  });

  it("RF-MAS-102: marcada desde los recordatorios y a la vez en Mascotas, antes de llegar el evento, la fila es de quien fue primero; desmarcada, un evento atrasado no la devuelve y otra persona puede marcarla", async () => {
    const own = await create("2027-01-04T06:00:00Z");
    const [morning] = await pending(own.id);
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-04T07:03:00Z")), { reminderId: String(morning?.id) }, { translate: h.t });
    const second = await log("2027-01-04T07:04:00Z", { careTaskId: own.id, slot: "08:00" }, h.carlos);
    expect(second).toMatchObject({ alreadyLogged: true, loggedByMemberId: home.eva, loggedAt: "2027-01-04T07:03:00.000Z" });
    await undo("2027-01-04T07:05:00Z", second.id);
    await h.deliver(home, at("2027-01-04T07:06:00Z"));
    expect(await logs()).toEqual([]);
    expect(await log("2027-01-04T07:07:00Z", { careTaskId: own.id, slot: "08:00" }, h.berta)).toMatchObject({ alreadyLogged: false, loggedByMemberId: home.berta });
    expect(await logs()).toHaveLength(1);
    await remove("2027-01-04T07:08:00Z", own.id);
    expect(await logs()).toMatchObject([{ careTaskId: null, title: "Paseo", loggedByMemberId: home.berta }]);
  });

  it("RF-MAS-102 y RF-MAS-104: completada tarde desde los recordatorios y vista aquí antes que su evento, la siguiente no se pierde", async () => {
    const own = await create("2027-01-04T06:00:00Z");
    const [first] = await pending(own.id);
    // Las 08:02 del día siguiente, sin que haya pasado el trabajo: el núcleo salta a la del 6.
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-05T07:02:00Z")), { reminderId: String(first?.id) }, { translate: h.t });
    expect(await log("2027-01-05T07:03:00Z", { careTaskId: own.id, forDate: "2027-01-04", slot: "08:00" })).toMatchObject({ alreadyLogged: true, loggedByMemberId: home.eva });
    expect(await series(own.id)).toEqual(["DONE 2027-01-04T07:00:00.000Z", "PENDING 2027-01-05T07:00:00.000Z"]);
  });

  it("RNF-MAS-03 (rutinas de todas): marcar una mientras se ponen al día o se retiran los avisos de una mascota no se interbloquea", async () => {
    const shared = await create("2027-01-04T06:00:00Z", { petId: null });
    const own = await create("2027-01-04T06:00:00Z", { title: "Comida" });
    const now = at("2027-01-04T07:01:00Z");
    const source = h.source(home, now);
    // Quien marca tiene ya la rutina y aún no ha pedido el turno de los recordatorios.
    // Con la última mascota se callan las de todas; con la primera, vuelven a avisar.
    for (const [status, work] of [["DECEASED", stopPet], ["ACTIVE", refreshPet]] as const) {
      await integrationDb().updateTable("pets_pet").set({ status }).where("id", "=", pet).execute();
      let other: Promise<void> | undefined;
      await source.db.transaction(async (tx) => {
        await lockCareTask(tx, shared.id);
        other = source.db.transaction((inner) => work({ ...source, db: inner }, pet));
        await new Promise((resolve) => setTimeout(resolve, 300));
        await lockSeries(tx);
      });
      await other;
      expect(await series(shared.id, ["PENDING"])).toHaveLength(status === "ACTIVE" ? 1 : 0);
    }
    expect(await series(own.id, ["PENDING"])).toEqual([]);
  });

  it("RNF-MAS-08 (rutinas): la actividad de las rutinas lleva el nombre de la mascota, nunca su título ni las notas de quien la marca", async () => {
    const own = await create("2027-01-04T06:00:00Z");
    await update("2027-01-04T06:01:00Z", own.id, { title: "Con la Pastilla A" });
    await create("2027-01-04T06:02:00Z", { petId: null, title: "Pastilla B" });
    await log("2027-01-04T07:01:00Z", { careTaskId: own.id, slot: "08:00", notes: "secreto" });
    for (const event of ["pets.careTask.created", "pets.careTask.updated"]) expect((await h.activity(home, event)).length).toBeGreaterThan(0);
    const all = await integrationDb().selectFrom("core_activity").selectAll().where("householdId", "=", home.id).execute();
    // El cierre del recordatorio, que anota el núcleo, dice solo de qué tipo es (`privateReminderTitles`).
    expect(await h.activity(home, "core.reminder.completed")).toMatchObject([{ summaryParams: { title: { i18n: "pets.entity.careTask" } } }]);
    for (const word of ["secreto", "Pastilla"]) expect(JSON.stringify(all)).not.toContain(word);
    expect(JSON.stringify(await h.outbox(home))).not.toContain("secreto");
  });
});
