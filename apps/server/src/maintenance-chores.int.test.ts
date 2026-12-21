import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { Chore } from "@fogarr/module-maintenance/contract";
import { loadEnv } from "@/core/config";
import { scanReminders } from "@/core/reminders";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// «Tareas del hogar» (docs/spec/06-mantenimiento.md, RF-MAN-61 a RF-MAN-65) contra PostgreSQL REAL:
// el módulo las declara y el núcleo las repite, reparte el turno y salta las que nadie hizo.

const TZ = "Europe/Madrid";
const weekly = { unit: "WEEK", every: 1, anchor: "DUE" } as const;
const daily = { unit: "DAY", every: 1, anchor: "DUE" } as const;

interface Reply<T = Record<string, unknown>> {
  status: number;
  json: T;
}

describe.skipIf(!integrationDatabaseAvailable())("mantenimiento: tareas del hogar (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-maintenance-chores-"));
  const people = createMcpHarness(() => app);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_man_chores");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const today = () => todayIn(TZ, new Date());
  const day = (days: number) => addToPlainDate(today(), { days });

  async function send<T = Record<string, unknown>>(person: McpPerson, method: string, rest: string, body?: unknown, householdId = person.householdId): Promise<Reply<T>> {
    const response = await app.request(`/api/v1/households/${householdId}${rest}`, {
      method,
      headers: { authorization: `Bearer ${person.key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, json: (await response.json()) as T };
  }
  async function ok<T = Record<string, unknown>>(person: McpPerson, method: string, rest: string, body?: unknown): Promise<T> {
    const reply = await send<T>(person, method, rest, body);
    expect(reply.status, `${method} ${rest}: ${JSON.stringify(reply.json)}`).toBeLessThan(300);
    return reply.json;
  }
  const C = (rest = "") => `/maintenance/chores${rest}`;

  async function newHome() {
    const ana = await people.household({ modules: ["maintenance"] });
    const join = (role: MemberRole) => people.join(ana.householdId, role, role);
    return { ana, join, homeId: ana.householdId };
  }
  const create = (person: McpPerson, body: Record<string, unknown> = {}) => ok<Chore>(person, "POST", C(), { title: "Sacar la basura", dueDate: today(), recurrence: weekly, ...body });
  const list = async (person: McpPerson) => (await ok<{ items: Chore[]; nextCursor: null }>(person, "GET", C())).items;
  const close = (person: McpPerson, chore: Chore, verb: "complete" | "skip") => ok(person, "POST", `/reminders/${chore.reminder.id}/${verb}`, {});
  const agenda = async (person: McpPerson) => (await ok<{ items: Array<{ title: string }> }>(person, "GET", `/calendar?from=${today()}&to=${day(20)}`)).items.map((item) => item.title);

  it("RF-MAN-61, RF-MAN-64: se crea, se ve, se edita y se quita; nace discreta y se salta sola salvo que se pida otra cosa", async () => {
    const { ana, homeId } = await newHome();
    const chore = await create(ana, { notes: "Contenedor marrón" });
    expect(chore).toMatchObject({ lastCompletedOn: null, lastCompletedByMemberId: null, canUpdate: true });
    expect(chore.reminder).toMatchObject({ title: "Sacar la basura", notes: "Contenedor marrón", dueDate: today(), kind: "maintenance.chore", missedPolicy: "SKIP", showInCalendar: false, leadTimes: [], assigneeMemberIds: [], ref: { moduleId: "maintenance", entityType: "chore", entityId: chore.id } });
    expect(await agenda(ana)).toEqual([]);

    const edited = await ok<Chore>(ana, "PATCH", C(`/${chore.id}`), { title: "Basura orgánica", showInCalendar: true, missedPolicy: "KEEP", recurrence: daily });
    expect(edited.reminder).toMatchObject({ title: "Basura orgánica", notes: "Contenedor marrón", dueDate: today(), showInCalendar: true, missedPolicy: "KEEP", recurrence: daily });
    expect(await agenda(ana)).toEqual(["Basura orgánica"]);
    expect(await ok<Chore>(ana, "GET", C(`/${chore.id}`))).toEqual(edited);
    // Cambiar la fecha no deja dos.
    expect((await ok<Chore>(ana, "PATCH", C(`/${chore.id}`), { dueDate: day(2), notes: null })).reminder).toMatchObject({ dueDate: day(2), notes: null });
    expect(await list(ana)).toHaveLength(1);

    expect(await ok(ana, "DELETE", C(`/${chore.id}`))).toEqual({ id: chore.id, deleted: true });
    expect(await list(ana)).toEqual([]);
    for (const [method, body] of [["GET"], ["PATCH", { title: "x" }], ["DELETE"]] as const) expect((await send(ana, method, C(`/${chore.id}`), body)).status, method).toBe(404);
    const activity = await integrationDb().selectFrom("core_activity").select("event").where("householdId", "=", homeId).where("event", "like", "maintenance.chore.%").orderBy("createdAt").execute();
    expect(activity.map((row) => row.event)).toEqual(["maintenance.chore.created", "maintenance.chore.updated", "maintenance.chore.updated", "maintenance.chore.deleted"]);
  });

  it("RF-MAN-61 (validación): se repite siempre, y vence un día o a una hora, no las dos", async () => {
    const { ana } = await newHome();
    const attempt = async (body: Record<string, unknown>) => (await send(ana, "POST", C(), { title: "x", ...body })).status;
    expect(await attempt({ dueDate: today() })).toBe(400);
    expect(await attempt({ recurrence: weekly })).toBeGreaterThanOrEqual(400);
    expect(await attempt({ recurrence: weekly, dueDate: today(), dueAt: new Date().toISOString() })).toBeGreaterThanOrEqual(400);
    expect(await attempt({ recurrence: { ...daily, weekdays: [1] }, dueDate: today() })).toBe(422);
    expect(await list(ana)).toEqual([]);
  });

  it("RF-MAN-62: a turnos rota con cada vez hecha; quitar el turno deja a quien le tocaba, y con turno no hay asignados fijos", async () => {
    const { ana, join } = await newHome();
    const [bea, carlos] = [await join("MEMBER"), await join("MEMBER")];
    const chore = await create(ana, { rotation: { mode: "OCCURRENCE", memberIds: [ana.memberId, bea.memberId, carlos.memberId] } });
    expect(chore.reminder).toMatchObject({ assigneeMemberIds: [ana.memberId], rotation: { nextMemberId: bea.memberId } });
    await close(ana, chore, "complete");
    const [second] = await list(ana);
    expect(second?.reminder).toMatchObject({ dueDate: day(7), assigneeMemberIds: [bea.memberId], rotation: { nextMemberId: carlos.memberId } });
    // Editar el título no mueve el turno.
    const renamed = await ok<Chore>(ana, "PATCH", C(`/${chore.id}`), { title: "Vidrio" });
    expect(renamed.reminder.assigneeMemberIds).toEqual([bea.memberId]);
    const fixed = await ok<Chore>(ana, "PATCH", C(`/${chore.id}`), { rotation: null });
    expect(fixed.reminder).toMatchObject({ rotation: null, assigneeMemberIds: [bea.memberId] });
    const both = { title: "x", dueDate: today(), recurrence: weekly, assigneeMemberIds: [ana.memberId], rotation: { mode: "OCCURRENCE", memberIds: [ana.memberId] } };
    expect((await send(ana, "POST", C(), both)).status).toBeGreaterThanOrEqual(400);
    // Asignada a alguien fijo y vuelta a turnos.
    await ok(ana, "PATCH", C(`/${chore.id}`), { assigneeMemberIds: [carlos.memberId] });
    const rotating = await ok<Chore>(ana, "PATCH", C(`/${chore.id}`), { rotation: { mode: "WEEK", memberIds: [carlos.memberId, ana.memberId] } });
    expect(rotating.reminder).toMatchObject({ assigneeMemberIds: [carlos.memberId], rotation: { nextMemberId: ana.memberId } });
  });

  it("RF-MAN-63: marcarla pasa a la vez siguiente y se ve quién la hizo por última vez; omitirla no cuenta como hecha", async () => {
    const { ana, join } = await newHome();
    const bea = await join("LIMITED");
    const chore = await create(ana);
    await close(bea, chore, "complete");
    const [next] = await list(ana);
    expect(next).toMatchObject({ id: chore.id, lastCompletedOn: today(), lastCompletedByMemberId: bea.memberId, reminder: { dueDate: day(7) } });
    await close(ana, next as Chore, "skip");
    expect(await list(ana)).toMatchObject([{ id: chore.id, lastCompletedOn: today(), lastCompletedByMemberId: bea.memberId, reminder: { dueDate: day(14) } }]);
    // Volver a una fecha que ya se hizo no se admite: se dice, no se calla.
    expect((await send(ana, "PATCH", C(`/${chore.id}`), { dueDate: today() })).status).toBe(422);
    expect((await list(ana))[0]?.reminder.dueDate).toBe(day(14));
  });

  it("RF-MAN-63 (se omite sola): si llega la siguiente y nadie la hizo, la anterior se salta; con «esperar», no", async () => {
    const { ana } = await newHome();
    const skips = await create(ana, { title: "Fregar", dueDate: day(-3), recurrence: daily });
    const keeps = await create(ana, { title: "Cristales", dueDate: day(-3), recurrence: daily, missedPolicy: "KEEP" });
    await scanReminders({ now: new Date() });
    const byTitle = Object.fromEntries((await list(ana)).map((chore) => [chore.reminder.title, chore]));
    expect(byTitle["Fregar"]).toMatchObject({ id: skips.id, lastCompletedOn: null, reminder: { dueDate: today() } });
    expect(byTitle["Cristales"]).toMatchObject({ id: keeps.id, reminder: { dueDate: day(-3) } });
  });

  it("RF-MAN-61 (límite): 100 por hogar; dos altas a la vez no lo pasan y quitar una deja sitio", async () => {
    const { ana, homeId } = await newHome();
    await create(ana);
    const [seed] = await integrationDb().selectFrom("core_reminder").selectAll().where("householdId", "=", homeId).execute();
    if (!seed) throw new Error("falta el recordatorio");
    const { recurrence, titleParams, ...copy } = seed;
    expect(titleParams).toBeNull();
    await integrationDb()
      .insertInto("core_reminder")
      .values(Array.from({ length: 98 }, () => {
        const refId = createId();
        return { ...copy, recurrence: JSON.stringify(recurrence), id: createId(), seriesId: createId(), refId, dedupeKey: `maintenance:chore:${refId}` };
      }))
      .execute();
    const replies = await Promise.all([1, 2, 3].map(() => send(ana, "POST", C(), { title: "Otra", dueDate: today(), recurrence: weekly })));
    expect(replies.map((reply) => reply.status).sort()).toEqual([201, 422, 422]);
    expect(replies.find((reply) => reply.status === 422)?.json).toMatchObject({ code: "CHORE_LIMIT_REACHED" });
    const all = await list(ana);
    expect(all).toHaveLength(100);
    await ok(ana, "DELETE", C(`/${all[0]?.id}`));
    await create(ana);
  });

  it("RF-MAN-61 (permisos): solo OWNER y ADMIN las crean, editan y quitan; MEMBER y LIMITED las ven y las marcan u omiten", async () => {
    const { ana, join } = await newHome();
    const [admin, member, limited] = [await join("ADMIN"), await join("MEMBER"), await join("LIMITED")];
    const chore = await create(ana);
    for (const who of [member, limited]) {
      expect(await ok<Chore>(who, "GET", C(`/${chore.id}`))).toMatchObject({ canUpdate: false, reminder: { canComplete: true } });
      expect((await send(who, "POST", C(), { title: "x", dueDate: today(), recurrence: weekly })).status).toBe(403);
      expect((await send(who, "PATCH", C(`/${chore.id}`), { title: "x" })).status).toBe(403);
      expect((await send(who, "DELETE", C(`/${chore.id}`))).status).toBe(403);
    }
    await close(member, await ok<Chore>(member, "GET", C(`/${chore.id}`)), "complete");
    const next = await ok<Chore>(limited, "GET", C(`/${chore.id}`));
    expect(next).toMatchObject({ lastCompletedByMemberId: member.memberId, reminder: { dueDate: day(7) } });
    await close(limited, next, "skip");
    expect((await ok<Chore>(ana, "GET", C(`/${chore.id}`))).reminder.dueDate).toBe(day(14));
    expect(await ok<Chore>(admin, "GET", C(`/${chore.id}`))).toMatchObject({ canUpdate: true });
    expect((await ok<Chore>(admin, "PATCH", C(`/${chore.id}`), { title: "De Bea" })).reminder.title).toBe("De Bea");
    const own = await ok<Chore>(admin, "POST", C(), { title: "Regar", dueDate: today(), recurrence: weekly });
    await ok(admin, "DELETE", C(`/${own.id}`));
    await ok(admin, "DELETE", C(`/${chore.id}`));
  });

  it("RNF-NUC-01 (tareas del hogar): las de otro hogar no se ven ni se tocan, ni se asignan a sus miembros", async () => {
    const [home, other] = [await newHome(), await newHome()];
    const theirs = await create(other.ana);
    const missing = await send(home.ana, "GET", C(`/${createId()}`));
    expect(missing.status).toBe(404);
    for (const [method, body] of [["GET"], ["PATCH", { title: "x" }], ["DELETE"]] as const) expect(await send(home.ana, method, C(`/${theirs.id}`), body), method).toEqual(missing);
    expect((await send(home.ana, "GET", C(), undefined, other.homeId)).status).toBe(404);
    expect(await list(home.ana)).toEqual([]);
    for (const extra of [{ assigneeMemberIds: [other.ana.memberId] }, { rotation: { mode: "OCCURRENCE", memberIds: [other.ana.memberId] } }]) {
      expect([404, 409, 422]).toContain((await send(home.ana, "POST", C(), { title: "x", dueDate: today(), recurrence: weekly, ...extra })).status);
    }
    expect(await list(home.ana)).toEqual([]);
    expect(await list(other.ana)).toHaveLength(1);
  });

  it("RF-MAN-63, RF-MAN-61 (a la vez): marcarla y editarla simultáneamente deja una sola vez pendiente, con el cambio", async () => {
    const { ana, homeId } = await newHome();
    for (let round = 0; round < 5; round += 1) {
      const chore = await create(ana, { title: `Ronda ${round}` });
      const [done, edited] = await Promise.all([send(ana, "POST", `/reminders/${chore.reminder.id}/complete`, {}), send(ana, "PATCH", C(`/${chore.id}`), { title: `Editada ${round}` })]);
      expect([done.status, edited.status]).toEqual([200, 200]);
      const rows = await integrationDb().selectFrom("core_reminder").select(["title", "status"]).where("householdId", "=", homeId).where("refId", "=", chore.id).where("status", "=", "PENDING").execute();
      expect(rows).toEqual([{ title: `Editada ${round}`, status: "PENDING" }]);
      expect(await ok<Chore>(ana, "GET", C(`/${chore.id}`))).toMatchObject({ lastCompletedOn: today(), reminder: { dueDate: day(7) } });
    }
  });
});
