import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LogDoseInput, MedicationDetail } from "@fogarr/module-pets/domain/types";
import { createId } from "@fogarr/core/lib/ids";
import { loadHouseholdContext, setHouseholdStatus, setModuleEnabled } from "@/core/households";
import { completeReminder, scanReminders, skipReminder } from "@/core/reminders";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { settleDoses } from "@/modules/pets/server/dose-reminders";
import { listDoses, logDose, undoDose } from "@/modules/pets/server/doses.service";
import { stopCare, syncCareReminders } from "@/modules/pets/server/care-reminders";
import { createMedication, finishMedication, getMedication, pauseMedication, removeMedication, resumeMedication, updateMedication } from "@/modules/pets/server/medications.service";
import { setPetStatus } from "@/modules/pets/server/pets.service";
import { sweepMedications } from "@/modules/pets/server/sweep.job";
import { getToday } from "@/modules/pets/server/today.service";
import { lockPet, timezoneOf } from "@/modules/pets/server/common";
import { lockMedication } from "@/modules/pets/server/care-reminders";
import { registry } from "@/modules/registry";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";

// Medicación: avisos, marcas, tomas sin confirmar y cambios de pauta (docs/spec/04-mascotas.md, apartados 3.4 y
// 8.5), contra PostgreSQL REAL y con el trabajo de verdad del núcleo. El reloj entra por el contexto: fechas
// FIJAS de 2027 con los instantes en UTC escritos a mano (Madrid: UTC+1 en invierno, UTC+2 en verano).

type Input = Omit<Parameters<typeof createMedication>[1], "householdId" | "petId" | "name">;
const at = (iso: string) => new Date(iso);
const iso = (value: Date | null) => value?.toISOString() ?? null;

describe.skipIf(!integrationDatabaseAvailable())("mascotas: tomas (PostgreSQL)", () => {
  let h: PetsHarness;
  let home: Home;
  let pet: string;

  beforeAll(async () => {
    h = await startPetsHarness("fogarr_pets_doses");
  });
  afterAll(async () => h?.stop());
  beforeEach(async () => {
    // El trabajo del núcleo pasa por todos los hogares: los de las pruebas anteriores, fuera.
    await integrationDb().updateTable("core_household").set({ status: "ARCHIVED" }).where("type", "<>", "PERSONAL").execute();
    home = await h.newHome();
    pet = await h.newPet(home);
  });

  const scan = (now: string) => scanReminders({ now: at(now) });
  const create = async (now: string, input: Input, petId = pet) => createMedication(await h.contextOf(h.ana, home, at(now)), { householdId: home.id, petId, name: "Pastilla A", ...input }, h.t);
  const daily = (now: string, timesOfDay: string[], extra: Partial<Input> = {}) => create(now, { schedule: "DAILY_TIMES", timesOfDay, ...extra });
  const mark = async (now: string, medicationId: string, scheduledAt: string | null, input: Partial<LogDoseInput> = {}, user: User = h.carlos) =>
    logDose(await h.contextOf(user, home, at(now)), { householdId: home.id, medicationId, ...(scheduledAt === null ? {} : { scheduledAt }), status: "GIVEN", ...input }, h.t);
  const undo = async (now: string, doseId: string, user: User = h.carlos) => undoDose(await h.contextOf(user, home, at(now)), { householdId: home.id, doseId }, h.t);
  const act = async <T,>(work: (ctx: Awaited<ReturnType<PetsHarness["contextOf"]>>, input: { householdId: string; medicationId: string }, t: PetsHarness["t"]) => Promise<T>, now: string, medicationId: string, user: User = h.ana) =>
    work(await h.contextOf(user, home, at(now)), { householdId: home.id, medicationId }, h.t);
  const detail = (now: string, medicationId: string): Promise<MedicationDetail> => act(getMedication, now, medicationId);
  const today = async (now: string, user: User = h.ana) => getToday(await h.contextOf(user, home, at(now)), { householdId: home.id }, h.t);
  const sweep = (now: string) => sweepMedications({}, { now: at(now), signal: new AbortController().signal } as Parameters<typeof sweepMedications>[1]);

  /** Los recordatorios de una medicación, sin los retirados: `estado hora`. */
  const series = async (medicationId: string, statuses?: string[]) =>
    (await h.reminders("medication", medicationId))
      .filter((row) => (statuses ? statuses.includes(row.status) : row.status !== "CANCELLED"))
      .sort((a, b) => Number(a.dueAt) - Number(b.dueAt) || a.status.localeCompare(b.status))
      .map((row) => `${row.status} ${iso(row.dueAt)}`);
  const rows = (medicationId: string) => integrationDb().selectFrom("pets_medication_dose").selectAll().where("medicationId", "=", medicationId).orderBy("scheduledAt").execute();
  /** Avisos de recordatorios del hogar a Ana, por orden. */
  const notices = async () =>
    (await integrationDb().selectFrom("core_notification").select(["type", "params", "recipientMemberId", "createdAt"]).where("householdId", "=", home.id).where("type", "like", "core.reminder.%").orderBy("createdAt").execute())
      .filter((row) => row.recipientMemberId === home.ana)
      .map((row) => `${row.type.slice("core.reminder.".length)} ${new Date((row.params as { due: number }).due).toISOString().slice(0, 16)}`);
  const snapshot = async () => ({
    reminders: await integrationDb().selectFrom("core_reminder").selectAll().where("householdId", "=", home.id).orderBy("id").execute(),
    medications: await integrationDb().selectFrom("pets_medication").selectAll().where("householdId", "=", home.id).orderBy("id").execute(),
    doses: await integrationDb().selectFrom("pets_medication_dose").selectAll().where("householdId", "=", home.id).orderBy("id").execute(),
    outbox: (await h.outbox(home)).length,
    notices: await integrationDb().selectFrom("core_notification").select("id").where("householdId", "=", home.id).orderBy("id").execute(),
  });
  const status = async (work: Promise<unknown>) => {
    const error = await work.then(() => null, (reason: unknown) => reason);
    return error as { name: string; code?: string; data?: Record<string, unknown> } | null;
  };

  // ------------------------------------------------------------------ Avisos

  it("RF-MAS-41 a y d: una serie diaria por hora hasta el último día, con aviso a su hora y los nombres solo dentro de fogarr", async () => {
    const own = await daily("2027-01-11T09:00:00Z", ["20:00", "08:00"], { endDate: "2027-01-12" });
    expect(own).toMatchObject({ timesOfDay: ["08:00", "20:00"], status: "ACTIVE", nextDoseAt: "2027-01-11T19:00:00.000Z", unconfirmedCount: 0 });
    const reminders = await h.reminders("medication", own.id);
    expect(reminders.map((row) => [row.dedupeKey, iso(row.dueAt)])).toEqual([
      [`pets:medication:${own.id}:08:00`, "2027-01-12T07:00:00.000Z"],
      [`pets:medication:${own.id}:20:00`, "2027-01-11T19:00:00.000Z"],
    ]);
    expect(reminders[0]).toMatchObject({ kind: "pets.medication.dose", missedPolicy: "CONFIRM", leadTimes: [0], overdueNotifyMinutes: 720, titleKey: "pets.reminder.dose", titleParams: { pet: "Nube", medication: "Pastilla A" }, recurrence: { unit: "DAY", every: 1, anchor: "DUE", until: "2027-01-12" }, assignees: [] });
    await scan("2027-01-11T19:01:00Z");
    expect(await notices()).toEqual(["due 2027-01-11T20:00"]);
    // La actividad, sin el medicamento.
    const activity = await h.activity(home, "pets.medication.started");
    expect(activity).toHaveLength(1);
    expect(JSON.stringify(activity)).not.toContain("Pastilla");
  });

  it("RF-MAS-41 b y c: cada 8 horas son tres series; cada 10, solo la próxima; «si hace falta», ninguna", async () => {
    const eight = await create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_HOURS", intervalHours: 8, firstDoseTime: "12:00" });
    expect(await series(eight.id)).toEqual(["PENDING 2027-01-11T11:00:00.000Z", "PENDING 2027-01-11T19:00:00.000Z", "PENDING 2027-01-12T03:00:00.000Z"]);
    const ten = await create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_HOURS", intervalHours: 10, firstDoseTime: "12:00" });
    expect(await series(ten.id)).toEqual(["PENDING 2027-01-11T11:00:00.000Z"]);
    expect((await h.reminders("medication", ten.id))[0]).toMatchObject({ dedupeKey: `pets:medication:${ten.id}:next`, recurrence: null, overdueNotifyMinutes: 600 });
    const needed = await create("2027-01-11T09:00:00Z", { schedule: "AS_NEEDED" });
    expect(await series(needed.id)).toEqual([]);
    expect(needed.nextDoseAt).toBeNull();
  });

  it("RNF-MAS-12: volver a poner al día una medicación, o el repaso diario, no escribe ni avisa de nada", async () => {
    await integrationDb().updateTable("pets_pet").set({ primaryCarerMemberId: home.berta }).where("id", "=", pet).execute();
    const fixed = await daily("2027-01-11T09:00:00Z", ["08:00", "20:00"], { endDate: "2027-02-01" });
    const next = await create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_DAYS", intervalDays: 3, firstDoseTime: "10:30" });
    expect((await h.reminders("medication", fixed.id))[0]?.assignees).toEqual([home.berta]);
    await scan("2027-01-11T19:01:00Z");
    await mark("2027-01-11T19:05:00Z", fixed.id, "2027-01-11T19:00:00Z");
    const before = await snapshot();
    for (const now of ["2027-01-11T19:10:00Z", "2027-01-12T02:30:00Z"]) await sweep(now);
    expect(await snapshot()).toEqual(before);
    // Con una llegada y sin marcar, tampoco se mueve.
    await scan("2027-01-12T07:01:00Z");
    const waiting = await snapshot();
    await sweep("2027-01-12T08:00:00Z");
    expect(await snapshot()).toEqual(waiting);
    expect(await series(next.id, ["PENDING"])).toHaveLength(1);
  });

  // ------------------------------------------------------------------ Marcar

  it("RF-MAS-42 b y RNF-MAS-03: dos personas a la vez dejan una sola toma y las dos ven quién fue", async () => {
    const own = await daily("2027-01-10T09:00:00Z", ["08:00"]);
    for (let day = 11; day <= 18; day += 1) {
      const dose = `2027-01-${day}T07:00:00.000Z`;
      const now = `2027-01-${day}T07:10:00Z`;
      const replies = await Promise.all([mark(now, own.id, dose, {}, h.ana), mark(now, own.id, dose, { status: "SKIPPED" }, h.eva), mark(now, own.id, dose, {}, h.carlos)]);
      const first = replies.filter((reply) => !reply.alreadyLogged);
      expect(first).toHaveLength(1);
      expect(new Set(replies.map((reply) => `${reply.id} ${reply.loggedByMemberId} ${reply.status}`)).size).toBe(1);
      expect(await series(own.id, ["PENDING"])).toEqual([`PENDING 2027-01-${day + 1}T07:00:00.000Z`]);
    }
    expect(await rows(own.id)).toHaveLength(8);
    expect(await series(own.id, ["UNCONFIRMED"])).toEqual([]);
  });

  it("RF-MAS-42 b y RNF-MAS-03: marcar a la vez que el núcleo la deja sin confirmar acaba siempre marcada, con una sola siguiente", async () => {
    const own = await daily("2027-01-10T09:00:00Z", ["08:00"]);
    for (let day = 11; day <= 18; day += 1) {
      // A las 08:00 del día siguiente se cumple el margen de la de `day`.
      const now = `2027-01-${day + 1}T07:00:30Z`;
      const [reply] = await Promise.all([mark(now, own.id, `2027-01-${day}T07:00:00.000Z`), scan(now)]);
      expect(reply.alreadyLogged).toBe(false);
      expect(await series(own.id, ["UNCONFIRMED"])).toEqual([]);
      expect(await series(own.id, ["PENDING"])).toEqual([`PENDING 2027-01-${day + 1}T07:00:00.000Z`]);
      await h.deliver(home, at(now));
      expect(await series(own.id, ["PENDING"])).toEqual([`PENDING 2027-01-${day + 1}T07:00:00.000Z`]);
    }
    expect(await rows(own.id)).toHaveLength(8);
  });

  it("RF-MAS-42 c: marcarla u omitirla desde los recordatorios deja su toma, con quien lo hizo; repetir la entrega, nada", async () => {
    const own = await daily("2027-01-11T09:00:00Z", ["12:00", "20:00"]);
    const [noon, night] = await h.reminders("medication", own.id);
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-11T11:03:00Z")), { reminderId: String(noon?.id) }, { translate: h.t });
    await skipReminder(await h.contextOf(h.berta, home, at("2027-01-11T19:07:00Z")), String(night?.id), { translate: h.t });
    // Sin orden y repetido.
    const events = (await h.outbox(home)).filter((row) => row.event.startsWith("core.reminder."));
    for (const row of [...events].reverse().concat(events)) await h.deliverRow(home, row, at("2027-01-11T19:08:00Z"));
    expect(await rows(own.id)).toMatchObject([
      { status: "GIVEN", scheduledAt: at("2027-01-11T11:00:00Z"), loggedAt: at("2027-01-11T11:03:00Z"), loggedByMemberId: home.eva },
      { status: "SKIPPED", scheduledAt: at("2027-01-11T19:00:00Z"), loggedAt: at("2027-01-11T19:07:00Z"), loggedByMemberId: home.berta },
    ]);
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-12T11:00:00.000Z", "PENDING 2027-01-12T19:00:00.000Z"]);
  });

  it("RF-MAS-42 b y c: quien la marca aquí antes de que llegue el evento ve a quien la completó desde los recordatorios", async () => {
    const own = await daily("2027-01-11T09:00:00Z", ["12:00"]);
    const [noon] = await h.reminders("medication", own.id);
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-11T11:03:00Z")), { reminderId: String(noon?.id) }, { translate: h.t });
    expect((await today("2027-01-11T11:04:00Z")).items).toMatchObject([{ status: "DONE", log: null }]);
    expect(await mark("2027-01-11T11:04:00Z", own.id, "2027-01-11T11:00:00Z")).toMatchObject({ alreadyLogged: true, loggedByMemberId: home.eva, loggedAt: "2027-01-11T11:03:00.000Z" });
    // Deshecha antes de que llegue: el evento atrasado no la trae de vuelta.
    const [row] = await rows(own.id);
    await undo("2027-01-11T11:05:00Z", String(row?.id));
    await h.deliver(home, at("2027-01-11T11:06:00Z"));
    await sweep("2027-01-11T11:07:00Z");
    expect(await rows(own.id)).toEqual([]);
    expect(await series(own.id, ["UNCONFIRMED"])).toEqual(["UNCONFIRMED 2027-01-11T11:00:00.000Z"]);
  });

  it("RF-MAS-42 e: reintentar con el mismo id devuelve la misma toma; el id con otra toma u otra medicación, 409", async () => {
    const own = await daily("2027-01-11T09:00:00Z", ["12:00", "20:00"]);
    const other = await daily("2027-01-11T09:00:00Z", ["12:00"]);
    const id = createId();
    const first = await mark("2027-01-11T11:01:00Z", own.id, "2027-01-11T11:00:00Z", { id });
    expect(first).toMatchObject({ id, alreadyLogged: false });
    expect(await mark("2027-01-11T11:02:00Z", own.id, "2027-01-11T11:00:00Z", { id })).toEqual(first);
    expect(await mark("2027-01-11T11:02:00Z", own.id, "2027-01-11T11:00:00Z", { id: createId() }, h.berta)).toMatchObject({ id, alreadyLogged: true, loggedByMemberId: home.carlos });
    expect(await status(mark("2027-01-11T11:02:00Z", own.id, "2027-01-11T19:00:00Z", { id }))).toMatchObject({ data: { reason: "log-id-reused" } });
    expect(await status(mark("2027-01-11T11:02:00Z", other.id, "2027-01-11T11:00:00Z", { id }))).toMatchObject({ data: { reason: "log-id-reused" } });
    expect(await status(mark("2027-01-11T11:02:00Z", own.id, "2027-01-11T11:00:00Z", { id: "no-vale" }))).toMatchObject({ data: { field: "id" } });
  });

  it("RF-MAS-42 d: una toma no programada no cierra ninguna; a una hora sin toma prevista o con más de un día de antelación, 422", async () => {
    const own = await daily("2027-01-11T09:00:00Z", ["12:00"]);
    expect(await mark("2027-01-11T10:00:00Z", own.id, null, { notes: "De más" })).toMatchObject({ scheduledAt: null, loggedAt: "2027-01-11T10:00:00.000Z", notes: "De más" });
    expect(await series(own.id)).toEqual(["PENDING 2027-01-11T11:00:00.000Z"]);
    for (const wrong of ["2027-01-11T11:01:00Z", "2027-01-13T11:00:00Z"]) expect(await status(mark("2027-01-11T10:30:00Z", own.id, wrong))).toMatchObject({ data: { field: "scheduledAt" } });
    expect(await status(mark("2027-01-11T10:30:00Z", createId(), "2027-01-11T11:00:00Z"))).toMatchObject({ code: "NOT_FOUND" });
    expect((await rows(own.id))).toHaveLength(1);
  });

  it("RF-MAS-42: marcada tarde, cuando ya había llegado la siguiente, esa siguiente no se pierde y avisa a su hora", async () => {
    const own = await daily("2027-01-10T09:00:00Z", ["08:00"]);
    await scan("2027-01-11T07:01:00Z");
    // Las 08:02 del día siguiente: la de ayer sigue pendiente porque el trabajo no ha vuelto a pasar.
    await mark("2027-01-12T07:02:00Z", own.id, "2027-01-11T07:00:00Z");
    expect(await series(own.id)).toEqual(["DONE 2027-01-11T07:00:00.000Z", "PENDING 2027-01-12T07:00:00.000Z"]);
    await scan("2027-01-12T07:05:00Z");
    expect(await notices()).toEqual(["due 2027-01-11T08:00", "due 2027-01-12T08:00"]);
  });

  it("RF-MAS-42 c: lo mismo si se completó tarde desde los recordatorios: el evento recupera la que el núcleo se saltó", async () => {
    const own = await daily("2027-01-10T09:00:00Z", ["08:00"]);
    const [first] = await h.reminders("medication", own.id);
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-12T07:02:00Z")), { reminderId: String(first?.id) }, { translate: h.t });
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-13T07:00:00.000Z"]);
    await h.deliver(home, at("2027-01-12T07:02:05Z"));
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-12T07:00:00.000Z"]);
    await mark("2027-01-12T07:04:00Z", own.id, "2027-01-12T07:00:00Z");
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-13T07:00:00.000Z"]);
    expect(await rows(own.id)).toHaveLength(2);
  });

  it("RF-MAS-42: marcada por adelantado con la anterior sin marcar, no avisa después; la anterior queda sin confirmar", async () => {
    const own = await daily("2027-01-10T09:00:00Z", ["08:00"]);
    await scan("2027-01-11T07:01:00Z");
    await mark("2027-01-11T21:00:00Z", own.id, "2027-01-12T07:00:00Z");
    expect(await series(own.id)).toEqual(["UNCONFIRMED 2027-01-11T07:00:00.000Z", "DONE 2027-01-12T07:00:00.000Z", "PENDING 2027-01-13T07:00:00.000Z"]);
    await h.deliver(home, at("2027-01-11T21:00:01Z"));
    for (const now of ["2027-01-12T07:01:00Z", "2027-01-12T12:00:00Z"]) await scan(now);
    expect(await notices()).toEqual(["due 2027-01-11T08:00"]);
    await scan("2027-01-13T07:01:00Z");
    expect(await notices()).toEqual(["due 2027-01-11T08:00", "due 2027-01-13T08:00"]);
  });

  it("RF-MAS-42: con otra anterior de la misma serie que aún no ha llegado, no se puede marcar", async () => {
    const own = await create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_HOURS", intervalHours: 10, firstDoseTime: "12:00" });
    expect(await status(mark("2027-01-11T10:00:00Z", own.id, "2027-01-11T21:00:00Z"))).toMatchObject({ data: { field: "scheduledAt" } });
    // La próxima, aunque falte un rato, sí.
    await mark("2027-01-11T10:50:00Z", own.id, "2027-01-11T11:00:00Z");
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-11T21:00:00.000Z"]);
    await scan("2027-01-11T11:05:00Z");
    expect(await notices()).toEqual([]);
  });

  // ------------------------------------------------------------------ Sin confirmar

  it("RF-MAS-46 a, c y d: las que nadie marca se acumulan sin confirmar, con un aviso cada una; marcar una no cambia las demás", async () => {
    const own = await daily("2027-01-11T05:00:00Z", ["08:00", "20:00"]);
    for (const now of ["2027-01-11T07:01:00Z", "2027-01-11T19:01:00Z", "2027-01-11T19:06:00Z", "2027-01-12T07:01:00Z", "2027-01-12T19:01:00Z"]) await scan(now);
    await h.deliver(home, at("2027-01-12T19:02:00Z"));
    // Los que salen en la misma pasada no tienen orden entre sí.
    expect((await notices()).sort()).toEqual(["due 2027-01-11T08:00", "due 2027-01-11T20:00", "due 2027-01-12T08:00", "due 2027-01-12T20:00", "unconfirmed 2027-01-11T08:00", "unconfirmed 2027-01-11T20:00", "unconfirmed 2027-01-12T08:00"]);
    const view = await today("2027-01-12T19:30:00Z");
    expect(view.unconfirmedDoses.map((dose) => dose.scheduledAt)).toEqual(["2027-01-11T07:00:00.000Z", "2027-01-11T19:00:00.000Z", "2027-01-12T07:00:00.000Z"]);
    expect(view.unconfirmedDoses[0]).toMatchObject({ medicationId: own.id, medicationName: "Pastilla A", petName: "Nube" });
    // La de hoy sin confirmar va arriba y no se repite en la lista del día.
    expect(view.items.map((item) => `${item.time} ${item.status}`)).toEqual(["20:00 LATE"]);
    await mark("2027-01-12T19:31:00Z", own.id, "2027-01-11T19:00:00Z", { loggedAt: "2027-01-11T19:20:00Z" });
    expect(await series(own.id)).toEqual(["UNCONFIRMED 2027-01-11T07:00:00.000Z", "DONE 2027-01-11T19:00:00.000Z", "UNCONFIRMED 2027-01-12T07:00:00.000Z", "PENDING 2027-01-12T19:00:00.000Z", "PENDING 2027-01-13T07:00:00.000Z"]);
    const read = await detail("2027-01-12T19:32:00Z", own.id);
    expect(read).toMatchObject({ unconfirmedCount: 2, adherence: { given: 1, skipped: 0, unconfirmed: 2, planned: 4 } });
    // RF-MAS-46 f: la hora real corregida.
    expect((await rows(own.id))[0]?.loggedAt).toEqual(at("2027-01-11T19:20:00Z"));
  });

  it("RF-MAS-46 g: de una en una, la siguiente sale a la hora prevista más el intervalo y avisa; marcar después la vieja no la mueve", async () => {
    const own = await create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_HOURS", intervalHours: 10, firstDoseTime: "12:00" });
    await scan("2027-01-11T11:01:00Z");
    await scan("2027-01-11T21:02:00Z");
    expect(await series(own.id)).toEqual(["UNCONFIRMED 2027-01-11T11:00:00.000Z"]);
    const [event] = (await h.outbox(home)).filter((row) => row.event === "core.reminder.unconfirmed");
    for (let i = 0; i < 2; i += 1) await h.deliverRow(home, event as NonNullable<typeof event>, at("2027-01-11T21:02:30Z"));
    expect(await series(own.id)).toEqual(["UNCONFIRMED 2027-01-11T11:00:00.000Z", "PENDING 2027-01-11T21:00:00.000Z"]);
    // Se creó dos minutos tarde y aun así avisa.
    await scan("2027-01-11T21:06:00Z");
    expect(await notices()).toEqual(["due 2027-01-11T12:00", "unconfirmed 2027-01-11T12:00", "due 2027-01-11T22:00"]);
    await mark("2027-01-11T21:30:00Z", own.id, "2027-01-11T11:00:00Z", { status: "SKIPPED" });
    expect(await series(own.id)).toEqual(["SKIPPED 2027-01-11T11:00:00.000Z", "PENDING 2027-01-11T21:00:00.000Z"]);
    // Marcada con hora y media de retraso, la siguiente sigue la prevista.
    await mark("2027-01-11T22:30:00Z", own.id, "2027-01-11T21:00:00Z");
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-12T07:00:00.000Z"]);
    expect((await integrationDb().selectFrom("pets_medication").select("nextDoseAt").where("id", "=", own.id).executeTakeFirstOrThrow()).nextDoseAt).toEqual(at("2027-01-12T07:00:00Z"));
  });

  it("RF-MAS-46 g: marcada cuando ya había pasado la siguiente de una en una, esa no se salta: queda pendiente y avisa", async () => {
    const own = await create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_HOURS", intervalHours: 5, firstDoseTime: "12:00" });
    await mark("2027-01-11T17:00:00Z", own.id, "2027-01-11T11:00:00Z");
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-11T16:00:00.000Z"]);
    await scan("2027-01-11T17:01:00Z");
    expect(await notices()).toEqual(["due 2027-01-11T17:00"]);
  });

  it("RF-MAS-46 e: marcada antes de que llegue la siguiente, no hay aviso de «sin confirmar»", async () => {
    const own = await daily("2027-01-11T05:00:00Z", ["08:00", "20:00"]);
    await scan("2027-01-11T07:01:00Z");
    await mark("2027-01-11T18:59:00Z", own.id, "2027-01-11T07:00:00Z");
    await scan("2027-01-11T19:01:00Z");
    expect(await notices()).toEqual(["due 2027-01-11T08:00", "due 2027-01-11T20:00"]);
  });

  it("RF-MAS-46 f y RF-NUC-169 j: una sin confirmar, sin decir cuándo, queda a su hora PREVISTA, se marque aquí o desde los recordatorios", async () => {
    const own = await daily("2027-01-11T06:00:00Z", ["08:00"]);
    for (const now of ["2027-01-11T07:00:00Z", "2027-01-12T07:00:00Z", "2027-01-13T07:00:00Z", "2027-01-14T07:00:00Z", "2027-01-15T07:00:00Z"]) await scan(now);
    const now = "2027-01-15T10:00:00Z";
    const late = (await h.reminders("medication", own.id)).filter((row) => row.status === "UNCONFIRMED").sort((a, b) => Number(a.dueAt) - Number(b.dueAt));
    expect(late).toHaveLength(4);
    const complete = async (id: string | undefined, doneAt?: string) => completeReminder(await h.contextOf(h.eva, home, at(now)), { reminderId: String(id), ...(doneAt ? { doneAt } : {}) }, { translate: h.t });

    expect(await mark(now, own.id, "2027-01-11T07:00:00Z")).toMatchObject({ loggedAt: "2027-01-11T07:00:00.000Z" });
    expect(await mark(now, own.id, "2027-01-12T07:00:00Z", { loggedAt: "2027-01-12T08:30:00Z" })).toMatchObject({ loggedAt: "2027-01-12T08:30:00.000Z" });
    // Desde los recordatorios, también quien solo sabe «completar».
    expect((await complete(late[2]?.id)).reminder).toMatchObject({ status: "DONE", completedAt: "2027-01-13T07:00:00.000Z", completedOn: "2027-01-13" });
    for (const wrong of ["2027-01-15T10:30:00Z", "2027-01-12T07:00:00Z"]) expect(await status(complete(late[3]?.id, wrong))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect((await complete(late[3]?.id, "2027-01-14T09:15:00Z")).reminder).toMatchObject({ completedAt: "2027-01-14T09:15:00.000Z" });
    await h.deliver(home, at(now));
    expect((await rows(own.id)).map((row) => iso(row.loggedAt))).toEqual(["2027-01-11T07:00:00.000Z", "2027-01-12T08:30:00.000Z", "2027-01-13T07:00:00.000Z", "2027-01-14T09:15:00.000Z"]);
    expect(await series(own.id, ["PENDING", "UNCONFIRMED"])).toEqual(["PENDING 2027-01-15T07:00:00.000Z"]);
    expect(await status(mark(now, own.id, "2027-01-11T07:00:00Z", { loggedAt: "2027-01-09T07:00:00Z" }))).toBeNull();
    // La pendiente también respeta la hora que se diga, y su siguiente no se pierde.
    const [pending] = (await h.reminders("medication", own.id)).filter((row) => row.status === "PENDING");
    expect((await complete(pending?.id, "2027-01-15T07:10:00Z")).reminder).toMatchObject({ completedAt: "2027-01-15T07:10:00.000Z" });
    await h.deliver(home, at(now));
    const [last] = (await rows(own.id)).slice(-1);
    expect(iso(last?.loggedAt ?? null)).toBe("2027-01-15T07:10:00.000Z");
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-16T07:00:00.000Z"]);
    // Sin decirla, la de ahora, con un solo toque.
    const other = await daily("2027-01-15T06:00:00Z", ["08:00"]);
    expect(await mark(now, other.id, "2027-01-15T07:00:00Z")).toMatchObject({ loggedAt: "2027-01-15T10:00:00.000Z" });
  });

  it("RF-MAS-46 h: deshacer una marca la devuelve a sin confirmar, sin aviso nuevo; la de otro no la deshace un LIMITED", async () => {
    const own = await daily("2027-01-11T05:00:00Z", ["08:00"]);
    const marked = await mark("2027-01-11T07:05:00Z", own.id, "2027-01-11T07:00:00Z");
    expect(await status(undo("2027-01-11T07:06:00Z", marked.id, h.eva))).toMatchObject({ code: "FORBIDDEN" });
    expect(await undo("2027-01-11T07:06:00Z", marked.id, h.berta)).toEqual({ id: marked.id, deleted: true });
    expect(await status(undo("2027-01-11T07:06:00Z", marked.id, h.berta))).toMatchObject({ code: "NOT_FOUND" });
    await scan("2027-01-11T07:10:00Z");
    expect(await series(own.id)).toEqual(["UNCONFIRMED 2027-01-11T07:00:00.000Z", "PENDING 2027-01-12T07:00:00.000Z"]);
    expect(await notices()).toEqual([]);
    // Se vuelve a marcar, ahora la propia de Eva, que sí puede deshacer.
    const again = await mark("2027-01-11T07:12:00Z", own.id, "2027-01-11T07:00:00Z", {}, h.eva);
    expect(again).toMatchObject({ alreadyLogged: false, loggedByMemberId: home.eva, canUndo: true });
    await undo("2027-01-11T07:13:00Z", again.id, h.eva);
    expect(await rows(own.id)).toEqual([]);
  });

  // ------------------------------------------------------------------ Pausar, terminar y cambiar

  it("RF-MAS-43 a y c y RF-MAS-46 i: pausar conserva lo que había llegado sin marcar y retira lo demás; reanudar sigue desde la próxima", async () => {
    const own = await daily("2027-01-11T05:00:00Z", ["08:00", "20:00"]);
    await scan("2027-01-11T07:01:00Z");
    const paused = await act(pauseMedication, "2027-01-11T10:00:00Z", own.id);
    expect(paused).toMatchObject({ status: "PAUSED", nextDoseAt: null, unconfirmedCount: 1 });
    expect(await series(own.id)).toEqual(["UNCONFIRMED 2027-01-11T07:00:00.000Z"]);
    expect(await status(act(pauseMedication, "2027-01-11T10:01:00Z", own.id))).toMatchObject({ code: "PET_MEDICATION_NOT_ACTIVE" });
    // En pausa se puede marcar la que quedó, y no reactiva nada.
    await mark("2027-01-11T10:02:00Z", own.id, "2027-01-11T07:00:00Z");
    expect(await series(own.id, ["PENDING", "UNCONFIRMED"])).toEqual([]);
    await scan("2027-01-12T19:01:00Z");
    expect(await notices()).toEqual(["due 2027-01-11T08:00"]);
    expect(await act(resumeMedication, "2027-01-13T10:00:00Z", own.id)).toMatchObject({ status: "ACTIVE", nextDoseAt: "2027-01-13T19:00:00.000Z" });
    expect(await series(own.id, ["PENDING", "UNCONFIRMED"])).toEqual(["PENDING 2027-01-13T19:00:00.000Z", "PENDING 2027-01-14T07:00:00.000Z"]);
    // Los días en pausa no aparecen como sin marcar ni cuentan como previstos.
    expect((await detail("2027-01-13T10:01:00Z", own.id)).adherence).toEqual({ given: 1, skipped: 0, unconfirmed: 0, planned: 1 });
    expect(await status(act(resumeMedication, "2027-01-13T10:01:00Z", own.id))).toMatchObject({ code: "PET_MEDICATION_NOT_ACTIVE" });
    expect(await act(finishMedication, "2027-01-13T20:00:00Z", own.id)).toMatchObject({ status: "COMPLETED", unconfirmedCount: 1 });
    expect(await status(act(finishMedication, "2027-01-13T20:01:00Z", own.id))).toMatchObject({ code: "PET_MEDICATION_NOT_ACTIVE" });
    expect(await h.activity(home, "pets.medication.finished")).toHaveLength(1);
  });

  it("RF-MAS-43: reanudar una pauta de una en una sigue su serie, sin crear las que pasaron en pausa", async () => {
    const own = await create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_DAYS", intervalDays: 2, firstDoseTime: "12:00" });
    await act(pauseMedication, "2027-01-11T10:00:00Z", own.id);
    await act(resumeMedication, "2027-01-14T10:00:00Z", own.id);
    expect(await series(own.id)).toEqual(["PENDING 2027-01-15T11:00:00.000Z"]);
  });

  it("RF-MAS-43 b y RF-MAS-46 a: pasado el último día termina con un solo aviso, y su última toma avisa si nadie la marca", async () => {
    const own = await daily("2027-01-11T09:00:00Z", ["08:00", "20:00"], { endDate: "2027-01-12" });
    await mark("2027-01-11T19:01:00Z", own.id, "2027-01-11T19:00:00Z");
    await mark("2027-01-12T07:01:00Z", own.id, "2027-01-12T07:00:00Z");
    await scan("2027-01-12T19:01:00Z");
    await sweep("2027-01-12T20:00:00Z");
    expect(await detail("2027-01-12T20:00:00Z", own.id)).toMatchObject({ status: "ACTIVE" });
    for (const now of ["2027-01-13T02:30:00Z", "2027-01-13T02:31:00Z"]) await sweep(now);
    expect(await detail("2027-01-13T03:00:00Z", own.id)).toMatchObject({ status: "COMPLETED" });
    const finished = await h.notices(home, "pets.medication.finished");
    expect(finished.map((row) => row.recipientMemberId).sort()).toEqual([home.ana, home.berta, home.carlos, home.eva].sort());
    await scan("2027-01-13T07:01:00Z");
    await h.deliver(home, at("2027-01-13T07:02:00Z"));
    await sweep("2027-01-14T02:30:00Z");
    expect(await series(own.id, ["PENDING", "UNCONFIRMED"])).toEqual(["UNCONFIRMED 2027-01-12T19:00:00.000Z"]);
    expect(await notices()).toEqual(["due 2027-01-12T20:00", "unconfirmed 2027-01-12T20:00"]);
    expect(await h.notices(home, "pets.medication.finished")).toHaveLength(4);
    const inbox = await h.ana.send("GET", `/api/v1/households/${home.id}/notifications`);
    expect(inbox.json.items).toContainEqual(expect.objectContaining({ title: "Nube: Pastilla A", body: "El tratamiento ha terminado" }));
  });

  it("RF-MAS-41 y RF-MAS-46: cambiar las horas a mitad cambia las series y conserva lo marcado y lo que falta por confirmar", async () => {
    const own = await daily("2027-01-11T05:00:00Z", ["08:00", "20:00"]);
    await mark("2027-01-11T07:01:00Z", own.id, "2027-01-11T07:00:00Z");
    await scan("2027-01-11T19:01:00Z");
    const edited = await updateMedication(await h.contextOf(h.ana, home, at("2027-01-11T20:00:00Z")), { householdId: home.id, medicationId: own.id, timesOfDay: ["09:00", "21:30"], endDate: "2027-01-20" }, h.t);
    expect(edited).toMatchObject({ timesOfDay: ["09:00", "21:30"], unconfirmedCount: 1 });
    expect(await series(own.id)).toEqual(["DONE 2027-01-11T07:00:00.000Z", "UNCONFIRMED 2027-01-11T19:00:00.000Z", "PENDING 2027-01-11T20:30:00.000Z", "PENDING 2027-01-12T08:00:00.000Z"]);
    // La de una hora que ya no existe se puede marcar igual.
    await mark("2027-01-11T20:05:00Z", own.id, "2027-01-11T19:00:00Z");
    // De horas fijas a una en una, y a «si hace falta».
    const change = async (input: Partial<Input>) => updateMedication(await h.contextOf(h.ana, home, at("2027-01-11T20:10:00Z")), { householdId: home.id, medicationId: own.id, ...input }, h.t);
    expect(await change({ schedule: "EVERY_N_DAYS", intervalDays: 2, firstDoseTime: "10:00" })).toMatchObject({ timesOfDay: [], intervalDays: 2, nextDoseAt: "2027-01-13T09:00:00.000Z" });
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-01-13T09:00:00.000Z"]);
    expect(await change({ schedule: "AS_NEEDED" })).toMatchObject({ intervalDays: null, firstDoseAt: null, nextDoseAt: null });
    expect(await series(own.id, ["PENDING"])).toEqual([]);
    expect(await rows(own.id)).toHaveLength(2);
    // Cambiar solo un texto no toca los avisos.
    const before = await series(own.id);
    await change({ notes: undefined, instructions: "Con agua" } as Partial<Input>);
    expect(await series(own.id)).toEqual(before);
  });

  it("RF-MAS-46: cambiar a mitad una pauta de una en una deja sin confirmar la que ya había llegado", async () => {
    const own = await create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_HOURS", intervalHours: 10, firstDoseTime: "12:00" });
    await updateMedication(await h.contextOf(h.ana, home, at("2027-01-11T12:00:00Z")), { householdId: home.id, medicationId: own.id, firstDoseTime: "14:00" }, h.t);
    expect(await series(own.id)).toEqual(["UNCONFIRMED 2027-01-11T11:00:00.000Z", "PENDING 2027-01-11T13:00:00.000Z"]);
    await h.deliver(home, at("2027-01-11T12:01:00Z"));
    expect(await series(own.id)).toEqual(["UNCONFIRMED 2027-01-11T11:00:00.000Z", "PENDING 2027-01-11T13:00:00.000Z"]);
  });

  it("RF-MAS-40 c: la pauta se comprueba entera, con el campo que falla", async () => {
    const now = "2027-01-11T09:00:00Z";
    const cases: [Input, string][] = [
      [{ schedule: "DAILY_TIMES" }, "timesOfDay"],
      [{ schedule: "DAILY_TIMES", timesOfDay: [] }, "timesOfDay"],
      [{ schedule: "DAILY_TIMES", timesOfDay: ["08:00", "08:03"] }, "timesOfDay"],
      [{ schedule: "DAILY_TIMES", timesOfDay: ["08:00"], intervalHours: 8 }, "intervalHours"],
      [{ schedule: "EVERY_N_HOURS", firstDoseTime: "08:00" }, "intervalHours"],
      [{ schedule: "EVERY_N_HOURS", intervalHours: 8 }, "firstDoseTime"],
      [{ schedule: "EVERY_N_DAYS", intervalHours: 8, firstDoseTime: "08:00" }, "intervalHours"],
      [{ schedule: "EVERY_N_DAYS", firstDoseTime: "08:00" }, "intervalDays"],
      [{ schedule: "AS_NEEDED", timesOfDay: ["08:00"] }, "timesOfDay"],
      [{ schedule: "DAILY_TIMES", timesOfDay: ["08:00"], startDate: "2027-01-11", endDate: "2027-01-10" }, "endDate"],
    ];
    for (const [input, field] of cases) expect(await status(create(now, input)), JSON.stringify(input)).toMatchObject({ code: "VALIDATION_ERROR", data: { field } });
    expect(await integrationDb().selectFrom("pets_medication").select("id").where("householdId", "=", home.id).execute()).toEqual([]);
  });

  it("RF-MAS-46 i: borrar la medicación, o que la mascota deje de cuidarse, retira también las que estaban sin confirmar", async () => {
    const own = await daily("2027-01-11T05:00:00Z", ["08:00"]);
    const other = await daily("2027-01-11T05:00:00Z", ["08:00"]);
    await scan("2027-01-11T07:01:00Z");
    await scan("2027-01-12T07:01:00Z");
    expect((await today("2027-01-12T08:00:00Z")).unconfirmedDoses).toHaveLength(2);
    expect(await status(act(removeMedication, "2027-01-12T08:00:00Z", own.id, h.carlos))).toMatchObject({ code: "FORBIDDEN" });
    await act(removeMedication, "2027-01-12T08:00:00Z", own.id);
    expect(await series(own.id)).toEqual([]);
    expect(await status(mark("2027-01-12T08:01:00Z", own.id, "2027-01-11T07:00:00Z"))).toMatchObject({ code: "NOT_FOUND" });
    const source = h.source(home, at("2027-01-12T08:02:00Z"));
    await source.db.transaction((tx) => stopCare({ ...source, db: tx }, pet));
    expect(await series(other.id)).toEqual([]);
    expect(await detail("2027-01-12T08:03:00Z", other.id)).toMatchObject({ status: "CANCELLED", unconfirmedCount: 0 });
    // Una marca que llega tarde se guarda, y no vuelve a avisar.
    const late = await mark("2027-01-12T08:04:00Z", other.id, "2027-01-11T07:00:00Z");
    expect(late.alreadyLogged).toBe(false);
    await undo("2027-01-12T08:05:00Z", late.id);
    expect(await series(other.id)).toEqual([]);
    expect(await rows(other.id)).toEqual([]);
  });

  // ------------------------------------------------------------------ Tomas que no se pueden perder

  const setPets = async (now: string, enabled: boolean) => {
    const load = () => loadHouseholdContext({ kind: "user", userId: h.ana.id, deviceId: null }, home.id, { descriptors: registry.descriptors, disabledModules: [], now: at(now) });
    const { ctx, source } = await load();
    await setModuleEnabled(ctx, { moduleId: "pets", enabled }, { descriptors: registry.descriptors, disabledModules: [], translate: h.t, lifecycle: undefined, source, reload: load });
  };
  /** Pasa el trabajo y entrega los eventos hasta que no queda nada por hacer. */
  const catchUp = async (now: string) => {
    for (let step = 0; step < 40; step += 1) {
      await scan(now);
      if ((await h.deliver(home, at(now))) === 0) return;
    }
    throw new Error("el trabajo no termina");
  };
  const every10 = () => create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_HOURS", intervalHours: 10, firstDoseTime: "12:00" });

  it("RF-MAS-102 a y RF-MAS-46 (de otro día): la de anoche sin marcar se ve hoy la primera, en «Hoy» y en la ficha, y se puede marcar", async () => {
    const own = await daily("2027-01-11T12:00:00Z", ["09:30", "22:00"]);
    await scan("2027-01-11T21:01:00Z");
    const lines = (items: { scheduledAt: string | null; status: string }[]) => items.map((item) => `${item.scheduledAt} ${item.status}`);
    const expected = ["2027-01-11T21:00:00.000Z LATE", "2027-01-12T08:30:00.000Z PENDING", "2027-01-12T21:00:00.000Z PENDING"];
    expect(lines((await today("2027-01-12T08:00:00Z")).items)).toEqual(expected);
    expect(lines((await detail("2027-01-12T08:00:00Z", own.id)).today)).toEqual(expected);
    // Es de hoy: mirando otro día no sale.
    const tomorrow = await getToday(await h.contextOf(h.ana, home, at("2027-01-12T08:00:00Z")), { householdId: home.id, date: "2027-01-13" } as Parameters<typeof getToday>[1], h.t);
    expect(lines(tomorrow.items)).toEqual(["2027-01-13T08:30:00.000Z PENDING", "2027-01-13T21:00:00.000Z PENDING"]);
    await mark("2027-01-12T08:05:00Z", own.id, "2027-01-11T21:00:00Z");
    expect(lines((await today("2027-01-12T08:06:00Z")).items)).toEqual(expected.slice(1));
  });

  it("RF-MAS-102 a y RF-MAS-43 b: cada 7 días se sigue viendo toda la semana, también la última de un tratamiento terminado", async () => {
    const weekly = await create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_DAYS", intervalDays: 7, firstDoseTime: "12:00" });
    const last = await create("2027-01-11T09:00:00Z", { schedule: "EVERY_N_DAYS", intervalDays: 7, firstDoseTime: "13:00", endDate: "2027-01-12" });
    await scan("2027-01-11T12:01:00Z");
    await sweep("2027-01-13T02:30:00Z");
    expect(await detail("2027-01-15T10:00:00Z", last.id)).toMatchObject({ status: "COMPLETED", today: [{ scheduledAt: "2027-01-11T12:00:00.000Z", status: "LATE" }] });
    expect((await today("2027-01-15T10:00:00Z")).items.map((item) => `${item.medicationId} ${item.time} ${item.status}`)).toEqual([`${weekly.id} 12:00 LATE`, `${last.id} 13:00 LATE`]);
    await mark("2027-01-15T10:01:00Z", last.id, "2027-01-11T12:00:00Z");
    expect((await today("2027-01-15T10:02:00Z")).items.map((item) => item.medicationId)).toEqual([weekly.id]);
  });

  it("RF-NUC-169 m y RF-MAS-46 (parada): marcar la de hoy tras días sin trabajo deja sin confirmar también las intermedias", async () => {
    const own = await daily("2027-01-10T09:00:00Z", ["08:00"]);
    await mark("2027-01-13T07:05:00Z", own.id, "2027-01-13T07:00:00Z");
    const expected = ["UNCONFIRMED 2027-01-11T07:00:00.000Z", "UNCONFIRMED 2027-01-12T07:00:00.000Z", "DONE 2027-01-13T07:00:00.000Z", "PENDING 2027-01-14T07:00:00.000Z"];
    expect(await series(own.id)).toEqual(expected);
    await catchUp("2027-01-13T07:10:00Z");
    expect(await series(own.id)).toEqual(expected);
    expect(await notices()).toEqual([]);
    // De una en una, igual; y no se salta una que aún no ha llegado.
    const ten = await every10();
    expect(await status(mark("2027-01-11T12:00:00Z", ten.id, "2027-01-12T07:00:00Z"))).toMatchObject({ data: { field: "scheduledAt" } });
    await mark("2027-01-12T08:00:00Z", ten.id, "2027-01-12T07:00:00Z");
    expect(await series(ten.id)).toEqual(["UNCONFIRMED 2027-01-11T11:00:00.000Z", "UNCONFIRMED 2027-01-11T21:00:00.000Z", "DONE 2027-01-12T07:00:00.000Z", "PENDING 2027-01-12T17:00:00.000Z"]);
  });

  it("RF-NUC-169 m y RF-MAS-46 g: con el módulo desactivado, una pauta de una en una salta a la vigente al volver, sin avisar de lo que pasó", async () => {
    const own = await every10();
    await setPets("2027-01-11T20:00:00Z", false);
    await setPets("2027-01-21T10:00:00Z", true);
    await catchUp("2027-01-21T10:05:00Z");
    await sweep("2027-01-21T10:06:00Z");
    // 11 ene 12:00 + 24 × 10 h = 21 ene 12:00; la anterior, a las 02:00, aún está en su margen.
    expect(await series(own.id)).toEqual(["UNCONFIRMED 2027-01-11T11:00:00.000Z", "PENDING 2027-01-21T01:00:00.000Z"]);
    expect(await notices()).toEqual([]);
    await catchUp("2027-01-21T11:05:00Z");
    expect((await notices()).sort()).toEqual(["due 2027-01-21T12:00", "unconfirmed 2027-01-21T02:00"]);
  });

  it("RF-NUC-169 m y RF-MAS-46 g: lo mismo con el hogar archivado; en cambio, una parada del servidor las crea todas", async () => {
    const own = await every10();
    await setHouseholdStatus(await h.contextOf(h.ana, home, at("2027-01-11T20:00:00Z")), { status: "ARCHIVED" });
    await setHouseholdStatus(await h.contextOf(h.ana, home, at("2027-01-14T10:00:00Z")), { status: "ACTIVE" });
    await catchUp("2027-01-14T10:05:00Z");
    expect(await series(own.id)).toEqual(["UNCONFIRMED 2027-01-11T11:00:00.000Z", "PENDING 2027-01-14T09:00:00.000Z"]);
    // Parada del 14 al 16, ya sin pausa.
    await catchUp("2027-01-16T00:00:00Z");
    expect(await series(own.id)).toEqual([
      "UNCONFIRMED 2027-01-11T11:00:00.000Z",
      ...["2027-01-14T09", "2027-01-14T19", "2027-01-15T05"].map((hour) => `UNCONFIRMED ${hour}:00:00.000Z`),
      "PENDING 2027-01-15T15:00:00.000Z",
    ]);
  });

  it("RF-MAS-42 b y c: completada tarde desde los recordatorios y vista aquí antes que su evento, la siguiente no se pierde y avisa", async () => {
    const own = await daily("2027-01-10T09:00:00Z", ["08:00"]);
    const [first] = await h.reminders("medication", own.id);
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-12T07:02:00Z")), { reminderId: String(first?.id) }, { translate: h.t });
    expect(await mark("2027-01-12T07:03:00Z", own.id, "2027-01-11T07:00:00Z")).toMatchObject({ alreadyLogged: true, loggedByMemberId: home.eva });
    const expected = ["DONE 2027-01-11T07:00:00.000Z", "PENDING 2027-01-12T07:00:00.000Z"];
    expect(await series(own.id)).toEqual(expected);
    await h.deliver(home, at("2027-01-12T07:04:00Z"));
    expect(await series(own.id)).toEqual(expected);
    await scan("2027-01-12T07:05:00Z");
    expect(await notices()).toEqual(["due 2027-01-12T08:00"]);
  });

  it("RNF-MAS-12 (repaso): completada tarde desde los recordatorios sin que llegue su evento, el repaso recupera la siguiente", async () => {
    const own = await daily("2027-01-10T09:00:00Z", ["08:00"]);
    const [first] = await h.reminders("medication", own.id);
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-12T07:02:00Z")), { reminderId: String(first?.id) }, { translate: h.t });
    await integrationDb().deleteFrom("core_event_outbox").where("householdId", "=", home.id).execute();
    await sweep("2027-01-13T02:30:00Z");
    expect(await series(own.id)).toEqual(["DONE 2027-01-11T07:00:00.000Z", "PENDING 2027-01-12T07:00:00.000Z"]);
    expect(await rows(own.id)).toHaveLength(1);
  });

  it("RF-MAS-46 h y RF-MAS-07: deshecha cuando la mascota ya no está, el repaso no la devuelve; lo que se dio antes, sí se apunta", async () => {
    const own = await daily("2027-01-11T05:00:00Z", ["08:00", "20:00"], { endDate: "2027-01-11" });
    const marked = await mark("2027-01-11T07:05:00Z", own.id, "2027-01-11T07:00:00Z");
    const night = (await h.reminders("medication", own.id)).find((row) => row.status === "PENDING");
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-11T19:03:00Z")), { reminderId: String(night?.id) }, { translate: h.t });
    await act(finishMedication, "2027-01-11T19:04:00Z", own.id);
    await setPetStatus(await h.contextOf(h.ana, home, at("2027-01-11T19:05:00Z")), { householdId: home.id, petId: pet, status: "DECEASED" }, h.t);
    await undo("2027-01-11T19:06:00Z", marked.id);
    await integrationDb().deleteFrom("core_event_outbox").where("householdId", "=", home.id).execute();
    await sweep("2027-01-12T02:30:00Z");
    expect(await rows(own.id)).toMatchObject([{ scheduledAt: at("2027-01-11T19:00:00Z"), loggedByMemberId: home.eva }]);
    expect(await series(own.id, ["PENDING", "UNCONFIRMED"])).toEqual([]);
  });

  it("RF-MAS-46 h (antes de su hora): deshacer un toque adelantado la deja pendiente y avisa a su hora, una sola vez y con una sola siguiente", async () => {
    const own = await daily("2027-01-11T05:00:00Z", ["20:00"]);
    const marked = await mark("2027-01-11T10:00:00Z", own.id, "2027-01-11T19:00:00Z");
    expect(await series(own.id)).toEqual(["DONE 2027-01-11T19:00:00.000Z", "PENDING 2027-01-12T19:00:00.000Z"]);
    await undo("2027-01-11T10:01:00Z", marked.id);
    expect(await series(own.id)).toEqual(["PENDING 2027-01-11T19:00:00.000Z"]);
    expect((await today("2027-01-11T10:02:00Z")).items).toMatchObject([{ status: "PENDING", log: null }]);
    await h.deliver(home, at("2027-01-11T10:03:00Z"));
    await sweep("2027-01-11T10:04:00Z");
    for (const now of ["2027-01-11T10:05:00Z", "2027-01-11T19:01:00Z", "2027-01-11T19:06:00Z"]) await scan(now);
    expect(await notices()).toEqual(["due 2027-01-11T20:00"]);
    await mark("2027-01-11T19:10:00Z", own.id, "2027-01-11T19:00:00Z");
    expect(await series(own.id)).toEqual(["DONE 2027-01-11T19:00:00.000Z", "PENDING 2027-01-12T19:00:00.000Z"]);
    await scan("2027-01-12T19:01:00Z");
    expect(await notices()).toEqual(["due 2027-01-11T20:00", "due 2027-01-12T20:00"]);
  });

  it("RF-MAS-46 h (antes de su hora): también de una en una, en la última de un tratamiento y completada desde los recordatorios", async () => {
    const ten = await every10();
    const early = await mark("2027-01-11T10:00:00Z", ten.id, "2027-01-11T11:00:00Z");
    await undo("2027-01-11T10:01:00Z", early.id);
    expect(await series(ten.id)).toEqual(["PENDING 2027-01-11T11:00:00.000Z"]);
    expect(await detail("2027-01-11T10:02:00Z", ten.id)).toMatchObject({ nextDoseAt: "2027-01-11T11:00:00.000Z" });
    const last = await daily("2027-01-11T09:00:00Z", ["13:00"], { endDate: "2027-01-11" });
    const [only] = await h.reminders("medication", last.id);
    await completeReminder(await h.contextOf(h.carlos, home, at("2027-01-11T10:03:00Z")), { reminderId: String(only?.id) }, { translate: h.t });
    const seen = await mark("2027-01-11T10:04:00Z", last.id, "2027-01-11T12:00:00Z");
    await undo("2027-01-11T10:05:00Z", seen.id);
    await h.deliver(home, at("2027-01-11T10:06:00Z"));
    expect(await series(last.id)).toEqual(["PENDING 2027-01-11T12:00:00.000Z"]);
    expect(await rows(last.id)).toEqual([]);
    await scan("2027-01-11T12:01:00Z");
    expect((await notices()).sort()).toEqual(["due 2027-01-11T12:00", "due 2027-01-11T13:00"]);
    // En pausa no vuelve a avisar.
    const other = await daily("2027-01-11T09:00:00Z", ["20:00"]);
    const ahead = await mark("2027-01-11T13:00:00Z", other.id, "2027-01-11T19:00:00Z");
    await act(pauseMedication, "2027-01-11T13:01:00Z", other.id);
    await undo("2027-01-11T13:02:00Z", ahead.id);
    expect(await series(other.id)).toEqual([]);
  });

  // ------------------------------------------------------------------ Cambio de hora

  it("RF-MAS-41 a (cambio de hora): a las 08:00 sigue avisando a las 08:00 en los dos cambios", async () => {
    const own = await daily("2027-03-27T06:00:00Z", ["08:00"]);
    await mark("2027-03-27T07:05:00Z", own.id, "2027-03-27T07:00:00Z");
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-03-28T06:00:00.000Z"]);
    await scan("2027-03-28T06:01:00Z");
    expect(await notices()).toEqual(["due 2027-03-28T08:00"]);
    const autumn = await daily("2027-10-30T05:00:00Z", ["08:00"]);
    await scan("2027-10-30T06:01:00Z");
    // 25 horas después: a las 24 aún no ha llegado la siguiente, y sigue pendiente la de su serie.
    await mark("2027-10-31T06:30:00Z", autumn.id, "2027-10-30T06:00:00Z");
    expect(await series(autumn.id, ["PENDING"])).toEqual(["PENDING 2027-10-31T07:00:00.000Z"]);
  });

  it("RF-MAS-41 a (cambio de hora): una serie que nace la noche que se salta sus 02:30 vuelve a las 02:30 al día siguiente", async () => {
    const own = await daily("2027-03-27T12:00:00Z", ["02:30"]);
    expect(await series(own.id)).toEqual(["PENDING 2027-03-28T01:30:00.000Z"]);
    await mark("2027-03-28T01:35:00Z", own.id, "2027-03-28T01:30:00Z");
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-03-29T00:30:00.000Z"]);
    await mark("2027-03-29T00:35:00Z", own.id, "2027-03-29T00:30:00Z");
    expect(await series(own.id, ["PENDING"])).toEqual(["PENDING 2027-03-30T00:30:00.000Z"]);
  });

  it("RF-MAS-42 (cambio de hora): dos horas que el cambio junta son una sola toma; marcarla cierra los dos avisos", async () => {
    const own = await daily("2027-03-27T12:00:00Z", ["02:30", "03:30"]);
    expect(await series(own.id)).toEqual(["PENDING 2027-03-28T01:30:00.000Z", "PENDING 2027-03-28T01:30:00.000Z"]);
    const marked = await mark("2027-03-28T01:35:00Z", own.id, "2027-03-28T01:30:00Z");
    expect(await series(own.id)).toEqual(["DONE 2027-03-28T01:30:00.000Z", "DONE 2027-03-28T01:30:00.000Z", "PENDING 2027-03-29T00:30:00.000Z", "PENDING 2027-03-29T01:30:00.000Z"]);
    await undo("2027-03-28T01:36:00Z", marked.id);
    expect((await today("2027-03-28T01:37:00Z")).unconfirmedDoses).toHaveLength(1);
    expect((await detail("2027-03-28T01:37:00Z", own.id)).unconfirmedCount).toBe(1);
  });

  // ------------------------------------------------------------------ Hoy, permisos y repaso

  it("RF-MAS-102 a (solo las tomas): «Hoy» no enseña como sin marcar las horas anteriores al alta ni las de una en pausa", async () => {
    const own = await daily("2027-01-11T12:00:00Z", ["08:00", "20:00"], { dose: "Media" });
    const items = async (now: string) => (await today(now)).items.map((item) => `${item.time} ${item.status}`);
    expect(await items("2027-01-11T12:01:00Z")).toEqual(["20:00 PENDING"]);
    expect((await today("2027-01-11T12:01:00Z")).items[0]).toMatchObject({ id: `dose:${own.id}:2027-01-11T19:00:00.000Z`, kind: "DOSE", petName: "Nube", title: "Pastilla A", detail: "Media", scheduledAt: "2027-01-11T19:00:00.000Z", log: null });
    expect(await items("2027-01-11T19:30:00Z")).toEqual(["20:00 LATE"]);
    await mark("2027-01-11T19:31:00Z", own.id, "2027-01-11T19:00:00Z", { notes: "Con comida" });
    expect((await today("2027-01-11T19:32:00Z", h.eva)).items[0]).toMatchObject({ status: "DONE", log: { loggedByMemberId: home.carlos, notes: "Con comida", canUndo: false } });
    expect(await items("2027-01-11T23:30:00Z")).toEqual(["08:00 PENDING", "20:00 PENDING"]);
    await act(pauseMedication, "2027-01-11T23:40:00Z", own.id);
    expect(await items("2027-01-11T23:41:00Z")).toEqual([]);
  });

  it("RNF-MAS-01 y RNF-MAS-02 (medicación): otro hogar no la ve, y un LIMITED marca pero no la crea ni la cambia", async () => {
    const own = await daily("2027-01-11T09:00:00Z", ["12:00"]);
    const elsewhere = await h.newHome();
    const foreign = await h.contextOf(h.ana, elsewhere, at("2027-01-11T11:00:00Z"));
    expect(await status(getMedication(foreign, { householdId: elsewhere.id, medicationId: own.id }, h.t))).toMatchObject({ code: "NOT_FOUND" });
    expect(await status(logDose(foreign, { householdId: elsewhere.id, medicationId: own.id, status: "GIVEN" }, h.t))).toMatchObject({ code: "NOT_FOUND" });
    expect(await status(listDoses(foreign, { householdId: elsewhere.id, medicationId: own.id }, h.t))).toMatchObject({ code: "NOT_FOUND" });
    const limited = await h.contextOf(h.eva, home, at("2027-01-11T11:00:00Z"));
    expect(await status(createMedication(limited, { householdId: home.id, petId: pet, name: "Pastilla B", schedule: "AS_NEEDED" }, h.t))).toMatchObject({ code: "FORBIDDEN" });
    expect(await status(updateMedication(limited, { householdId: home.id, medicationId: own.id, name: "Otra" }, h.t))).toMatchObject({ code: "FORBIDDEN" });
    await mark("2027-01-11T11:01:00Z", own.id, "2027-01-11T11:00:00Z", {}, h.eva);
    const page = await listDoses(limited, { householdId: home.id, medicationId: own.id }, h.t);
    expect(page.items).toMatchObject([{ loggedByMemberId: home.eva, canUndo: true }]);
  });

  it("RNF-MAS-12: el repaso recupera lo completado desde el núcleo cuyo evento no se entregó", async () => {
    const own = await daily("2027-01-11T09:00:00Z", ["12:00"]);
    const [noon] = await h.reminders("medication", own.id);
    await completeReminder(await h.contextOf(h.eva, home, at("2027-01-11T11:03:00Z")), { reminderId: String(noon?.id) }, { translate: h.t });
    await integrationDb().deleteFrom("core_event_outbox").where("householdId", "=", home.id).execute();
    await sweep("2027-01-12T02:30:00Z");
    expect(await rows(own.id)).toMatchObject([{ status: "GIVEN", loggedByMemberId: home.eva, loggedAt: at("2027-01-11T11:03:00Z") }]);
    const before = await snapshot();
    await sweep("2027-01-12T02:31:00Z");
    expect(await snapshot()).toEqual(before);
  });

  it("RNF-MAS-03: marcar, deshacer, cambiar la pauta y el repaso a la vez no se bloquean ni duplican", async () => {
    const own = await daily("2027-01-10T09:00:00Z", ["08:00", "20:00"]);
    for (let day = 11; day <= 15; day += 1) {
      const now = `2027-01-${day}T07:01:00Z`;
      const dose = `2027-01-${day}T07:00:00Z`;
      const source = h.source(home, at(now));
      await Promise.all([
        mark(now, own.id, dose),
        mark(now, own.id, dose, {}, h.berta),
        scan(now),
        sweep(now),
        updateMedication(await h.contextOf(h.ana, home, at(now)), { householdId: home.id, medicationId: own.id, instructions: `Día ${day}` }, h.t),
        source.db.transaction(async (tx) => syncCareReminders({ ...source, db: tx }, await lockPet(tx, pet))),
        source.db.transaction(async (tx) => {
          const locked = await lockMedication(tx, own.id);
          if (locked) await settleDoses({ ...source, db: tx }, locked.pet, locked.medication, await timezoneOf(tx));
        }),
      ]);
      expect((await rows(own.id)).filter((row) => row.scheduledAt?.getTime() === at(dose).getTime())).toHaveLength(1);
      expect((await series(own.id, ["PENDING"])).length).toBe(2);
    }
  }, 120_000);
});
