import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { createAccountHarness, dumpTables, ORIGIN, PASSWORD, tracesOf, type Person, type Reply } from "@/core/account/testing";
import { settleLastSeen } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { jsonb, tenantDb } from "@/core/db";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, withSingleConnection, type FreshDatabase } from "@/core/testing/integration";
import { createPasswordReset } from "@/core/users";
import { seedExpenses } from "@/modules/expenses/seed";
import { onMemberLeft } from "@/modules/lists/server/on-member-left";
import { registry } from "@/modules/registry";
import { verifyLedger } from "../scripts/verify-ledger";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Borrar la cuenta propia (docs/spec/01-nucleo.md, RF-NUC-17) contra PostgreSQL real.

const REMOVE = "/api/v1/me";
const FORMER = "Antiguo miembro";
const DAY = 86_400_000;
const inDays = (days: number) => addToPlainDate(todayIn("Europe/Madrid", new Date()), { days });
const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

describe.skipIf(!integrationDatabaseAvailable())("borrar mi cuenta (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-account-removal-"));
  const h = createAccountHarness(() => app);
  const db = () => integrationDb();

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_account_removal");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_REGISTRATION: "open", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });
  });
  afterAll(async () => {
    await settleLastSeen();
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const remove = (person: Pick<Person, "cookie">, body: Record<string, unknown> = {}) => h.as(person).send("DELETE", REMOVE, { password: PASSWORD, memberName: "keep", ...body });
  const check = async (person: Person) => (await h.as(person).ok("GET", "/api/v1/me/removal-check")).json;
  const exists = async (person: Person) => (await db().selectFrom("core_user").select("id").where("id", "=", person.id).executeTakeFirst()) !== undefined;
  const memberRow = (id: string) => db().selectFrom("core_member").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const removed = (reply: Reply) => {
    expect(reply.status, reply.text).toBe(200);
    expect(reply.json).toEqual({ removed: true });
  };

  /** Ana en un hogar de Eva con de todo: gastos, liquidaciones, listas, recordatorios y turnos. */
  async function fullLife() {
    const [ana, eva, leo] = [await h.createPerson("Ana"), await h.createPerson("Eva"), await h.createPerson("Leo")];
    const casa = await h.createHousehold(eva, "Casa");
    const m = { eva: await h.memberId(casa, eva), ana: await h.join(casa, ana, "ADMIN"), leo: await h.join(casa, leo) };
    const everyone = [m.ana, m.eva, m.leo].map((memberId) => ({ memberId }));
    const E = (rest: string) => H(casa, `/expenses${rest}`);

    await h.as(ana).ok("POST", E("/expenses"), { description: "Compra grande", amountCents: 10_001, split: { strategy: "EQUAL", participants: everyone } });
    await h.as(eva).ok("POST", E("/expenses"), { description: "Luz", amountCents: 7_003, split: { strategy: "EQUAL", participants: everyone } });
    await h.as(leo).ok("POST", E("/expenses"), { description: "Regalo", amountCents: 2_500, split: { strategy: "EXCLUSIVE", participants: [{ memberId: m.ana }] } });
    await h.as(eva).ok("POST", E("/settlements"), { fromMemberId: m.leo, toMemberId: m.eva, amountCents: 500 });
    await h.as(ana).ok("POST", E("/settlements"), { fromMemberId: m.ana, toMemberId: m.leo, amountCents: 700 });

    const secret = (await h.as(ana).ok("POST", H(casa, "/lists/lists"), { name: "Sorpresa", visibility: "PRIVATE" })).json.id as string;
    const shared = (await h.as(ana).ok("POST", H(casa, "/lists/lists"), { name: "Bricolaje" })).json.id as string;
    // Con clave de idempotencia: la respuesta guardada también es suya.
    await h.as(ana).ok("POST", H(casa, `/lists/lists/${shared}/items`), { name: "Tornillos", assignedToMemberId: m.ana }, { "idempotency-key": `clave-${createId()}` });

    const weekly = { unit: "WEEK", every: 1, anchor: "DUE" };
    const turn = (await h.as(eva).ok("POST", H(casa, "/reminders"), { title: "Basura", dueDate: inDays(30), recurrence: weekly, rotation: { mode: "OCCURRENCE", memberIds: [m.ana, m.eva] } })).json.id as string;
    const assigned = (await h.as(eva).ok("POST", H(casa, "/reminders"), { title: "Caldera", dueDate: inDays(20), assigneeMemberIds: [m.ana] })).json.id as string;
    return { ana, eva, leo, casa, m, secret, shared, turn, assigned };
  }

  it("RF-NUC-17 (nada cambia en Gastos): tras borrar la cuenta, gastos, asientos y saldos son idénticos byte a byte, el libro cuadra, y su ficha queda sin cuenta, con el nombre elegido, fuera de turnos y sin asignaciones", async () => {
    const { ana, eva, casa, m, secret, shared, turn, assigned } = await fullLife();
    const personal = (await h.personalHousehold(ana)).householdId;
    const isModuleData = (name: string) => name.startsWith("expenses_") || name.startsWith("maintenance_") || name.startsWith("vehicles_") || name.startsWith("pets_") || name.startsWith("lists_");
    const before = await dumpTables(isModuleData);
    const balances = (await h.as(eva).ok("GET", H(casa, "/expenses/balances"))).json;
    expect(before["expenses_ledger_entry"]?.length).toBeGreaterThan(0);
    expect(await check(ana)).toMatchObject({ method: "password", blockers: [], lastAdmin: false, sharedHouseholds: [{ id: casa, name: "Casa" }], personalHouseholdId: personal });
    const everything = await dumpTables((name) => !["core_session", "core_user"].includes(name));
    await check(ana);
    expect(await dumpTables((name) => !["core_session", "core_user"].includes(name))).toEqual(everything);

    removed(await remove(ana, { memberName: "anonymize" }));

    const after = await dumpTables(isModuleData);
    // Lo del hogar personal (una lista «Compra», ajustes) se va con él; del compartido, ni una coma.
    const shareds = (rows: Record<string, string[]>) => Object.fromEntries(Object.entries(rows).map(([name, lines]) => [name, lines.filter((line) => !line.includes(personal))]));
    expect(shareds(after)).toEqual(shareds(before));
    expect(JSON.stringify(after)).not.toContain(personal);
    expect((await h.as(eva).ok("GET", H(casa, "/expenses/balances"))).json.members.map((row: { memberId: string; balanceCents: number }) => [row.memberId, row.balanceCents])).toEqual(
      balances.members.map((row: { memberId: string; balanceCents: number }) => [row.memberId, row.balanceCents]),
    );
    expect((await verifyLedger(db(), { households: [casa] })).reports.flatMap((report) => report.differences)).toEqual([]);

    expect(await memberRow(m.ana)).toMatchObject({ userId: null, status: "LEFT", leftAt: expect.any(Date), displayName: FORMER, avatar: null, preferences: null });
    expect(await db().selectFrom("core_household").select("id").where("id", "=", personal).execute()).toEqual([]);
    const assigneesOf = async (id: string) => (await db().selectFrom("core_reminder_assignee").select("memberId").where("reminderId", "=", id).execute()).map((row) => row.memberId);
    // El turno pasa a Eva; lo asignado a Ana se queda sin nadie.
    expect(await assigneesOf(turn)).toEqual([m.eva]);
    expect(await assigneesOf(assigned)).toEqual([]);
    const left = await db().selectFrom("core_activity").selectAll().where("householdId", "=", casa).where("event", "=", "core.member.left").execute();
    expect(left).toHaveLength(1);
    expect(JSON.stringify(left)).toContain("ACCOUNT_DELETED");

    // La baja llega a Listas: archiva la privada, que sigue sin verla nadie; la compartida se queda.
    await onMemberLeft({ id: "entrega", event: "core.member.left", householdId: casa, payload: { memberId: m.ana, reason: "ACCOUNT_DELETED" }, actor: { kind: "user", memberId: null }, occurredAt: new Date(), db: tenantDb(db(), casa), now: new Date() });
    expect((await db().selectFrom("lists_list").select("archivedAt").where("id", "=", secret).executeTakeFirstOrThrow()).archivedAt).toBeInstanceOf(Date);
    expect((await h.as(eva).get(H(casa, `/lists/lists/${secret}`))).status).toBe(404);
    expect((await h.as(eva).get(H(casa, `/lists/lists/${shared}`))).status).toBe(200);
    expect((await h.as(eva).get(H(casa, "/members?includeInactive=true"))).text).not.toContain(ana.email);
  });

  it("RF-NUC-17 (rastro): recorre el esquema entero y ni el identificador de la persona ni su correo quedan en ninguna columna; de lo que administró queda que lo hizo un administrador", async () => {
    const { ana, eva, leo, casa, m } = await fullLife();
    const { shared: listOfEva } = await (async () => ({ shared: (await h.as(eva).ok("POST", H(casa, "/lists/lists"), { name: "De Eva" })).json.id as string }))();
    await db().updateTable("core_user").set({ isInstanceAdmin: true }).where("id", "in", [ana.id, eva.id]).execute();
    // Un hogar que creó y pasó a otra persona, y otro del que ya había salido.
    const given = await h.createHousehold(ana, "Cedido");
    await h.join(given, eva, "OWNER");
    const left = await h.createHousehold(leo, "Piso antiguo");
    const oldMember = await h.join(left, ana);
    await h.as(ana).ok("DELETE", H(left, `/members/${oldMember}`), {});
    // Todo lo que apunta a la persona sin clave foránea, o la nombra.
    await h.pair(ana);
    await h.createKey(ana);
    await h.createKey(ana, { householdId: casa });
    await h.as(ana).ok("POST", H(casa, "/invites"), { expiresAt: new Date(Date.now() + 7 * DAY).toISOString() });
    await createPasswordReset(ana.email, { now: new Date() });
    await h.as(ana).ok("PATCH", "/api/v1/me", { image: "🦊" });
    await db().insertInto("core_two_factor").values({ id: createId(), userId: ana.id, secret: "x", backupCodes: "x", verified: false }).execute();
    await db().insertInto("core_verification").values([{ id: createId(), identifier: "2fa-prueba", value: ana.id, expiresAt: new Date(Date.now() + DAY) }]).execute();
    await db().insertInto("core_account_email").values({ id: createId(), userId: ana.id, kind: "NOTICE_CHANGED", address: ana.email, expiresAt: new Date(Date.now() + DAY), updatedAt: new Date() }).execute();
    const adminEvent = createId();
    await db().insertInto("core_security_event").values({ id: adminEvent, userId: eva.id, kind: "admin.resetLinkCreated", detail: jsonb({ byUserId: ana.id }) }).execute();
    const exportIds = [createId(), createId()];
    await db()
      .insertInto("core_household_export")
      .values([
        { id: exportIds[0]!, householdId: casa, requestedByMemberId: m.ana, status: "READY", storageKey: `${casa}/${exportIds[0]}.zip`, sizeBytes: 10, readyAt: new Date(), expiresAt: new Date(Date.now() + 7 * DAY) },
        { id: exportIds[1]!, householdId: casa, requestedByMemberId: m.ana, status: "PENDING" },
      ])
      .execute();
    await h.as(ana).send("POST", H(casa, `/lists/lists/${listOfEva}/items`), { name: "Pan" }, { "idempotency-key": `clave-${createId()}` });
    await settleLastSeen();
    // Lo que se busca está puesto de verdad antes de borrar.
    expect(await tracesOf(ana.id)).toEqual(expect.arrayContaining(["core_account_email.userId", "core_household.createdByUserId", "core_idempotency_key.actorUserId", "core_member.userId", "core_rate_limit.key", "core_security_event.detail", "core_verification.value"]));

    removed(await remove(ana));

    expect(await tracesOf(ana.id)).toEqual([]);
    expect(await tracesOf(ana.email)).toEqual([]);
    for (const id of [m.ana, oldMember]) expect(await memberRow(id)).toMatchObject({ userId: null, status: "LEFT", displayName: "Ana" });
    // De la baja antigua no se anuncia otra.
    expect(await db().selectFrom("core_activity").select("id").where("householdId", "=", left).where("event", "=", "core.member.left").execute()).toHaveLength(1);
    expect((await db().selectFrom("core_security_event").select("detail").where("id", "=", adminEvent).executeTakeFirstOrThrow()).detail).toEqual({ byUserId: null });
    expect((await h.as(eva).ok("GET", "/api/v1/me/security-events")).json.items.find((event: { id: string }) => event.id === adminEvent)).toMatchObject({ byAdmin: true });
    const exports = await db().selectFrom("core_household_export").select(["id", "status", "error", "expiresAt"]).where("id", "in", exportIds).execute();
    expect(exports.find((row) => row.id === exportIds[1])).toMatchObject({ status: "FAILED", error: "NOT_ALLOWED" });
    expect(exports.find((row) => row.id === exportIds[0])!.expiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect((await db().selectFrom("core_household_invite").select("revokedAt").where("householdId", "=", casa).execute()).every((row) => row.revokedAt !== null)).toBe(true);
    // El otro administrador y sus hogares siguen igual.
    expect((await h.as(eva).get(H(given))).status).toBe(200);
  });

  it("RF-NUC-17 (credenciales): sesiones, dispositivo —acceso y refresco— y claves de API dejan de valer en su siguiente petición", async () => {
    const ana = await h.createPerson("Ana");
    const second = await h.openSession(ana.email);
    const device = await h.pair(ana);
    const { key } = await h.createKey(ana);
    for (const bearer of [device.accessToken, key]) expect((await h.call("GET", "/api/v1/me", undefined, { bearer })).status).toBe(200);
    removed(await remove(ana));
    for (const cookie of [ana.cookie, second]) expect((await h.call("GET", "/api/v1/me", undefined, { cookie })).status).toBe(401);
    for (const bearer of [device.accessToken, key]) expect((await h.call("GET", "/api/v1/me", undefined, { bearer })).status).toBe(401);
    expect((await h.refresh(device.refreshToken)).status).toBe(401);
    expect((await h.call("POST", "/api/auth/sign-in/email", { email: ana.email, password: PASSWORD })).status).toBe(401);
    expect((await remove(ana)).status).toBe(401);
  });

  it("RF-NUC-17 y RF-NUC-33: con el mismo correo se puede crear otra cuenta, y no recupera la ficha antigua aunque vuelva a entrar en el hogar", async () => {
    const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
    const casa = await h.createHousehold(eva, "Casa");
    const old = await h.join(casa, ana);
    removed(await remove(ana));
    const again = await h.createPerson("Ana", { email: ana.email });
    expect(again.id).not.toBe(ana.id);
    expect((await h.as(again).get(H(casa))).status).toBe(404);
    expect((await h.as(again).ok("GET", "/api/v1/households")).json.items.map((item: { type: string }) => item.type)).toEqual(["PERSONAL"]);
    const { token } = (await h.as(eva).ok("POST", H(casa, "/invites"), { expiresAt: new Date(Date.now() + 7 * DAY).toISOString() })).json;
    await h.as(again).ok("POST", "/api/v1/invites/claim", { token });
    expect(await h.memberId(casa, again)).not.toBe(old);
    expect(await memberRow(old)).toMatchObject({ userId: null, status: "LEFT" });
  });

  describe("quién es", () => {
    it("RF-NUC-17 (identidad): sin contraseña, 403 CONFIRMATION_REQUIRED; con una mala, PASSWORD_INCORRECT; al sexto intento en 15 minutos, 429 aunque sea la buena; y no se borra nada", async () => {
      const ana = await h.createPerson("Ana");
      const missing = await h.as(ana).send("DELETE", REMOVE, { memberName: "keep" });
      expect([missing.status, missing.json.code, missing.json.data]).toEqual([403, "CONFIRMATION_REQUIRED", { method: "password" }]);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const wrong = await remove(ana, { password: "no-es-esta-contraseña" });
        expect([wrong.status, wrong.json.code]).toEqual([403, "PASSWORD_INCORRECT"]);
      }
      const limited = await remove(ana);
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await exists(ana)).toBe(true);
      expect((await h.eventsOf(ana.id)).filter((event) => event.kind === "identity.confirmationFailed")).toHaveLength(5);
    });

    it("RF-NUC-17 (solo SSO): sin contraseña hace falta haber entrado hace menos de 10 minutos", async () => {
      const ana = await h.createPerson("Ana");
      await h.makeSsoOnly(ana);
      expect(await check(ana)).toMatchObject({ method: "signIn", recentlySignedIn: true });
      await db().updateTable("core_session").set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where("userId", "=", ana.id).execute();
      expect(await check(ana)).toMatchObject({ method: "signIn", recentlySignedIn: false });
      const old = await h.as(ana).send("DELETE", REMOVE, { memberName: "keep" });
      expect([old.status, old.json.code, old.json.data]).toEqual([403, "CONFIRMATION_REQUIRED", { method: "signIn" }]);
      expect(await exists(ana)).toBe(true);
      await db().updateTable("core_session").set({ createdAt: new Date() }).where("userId", "=", ana.id).execute();
      removed(await h.as(ana).send("DELETE", REMOVE, { memberName: "keep" }));
    });

    it("RF-NUC-17 (credencial): un dispositivo y una clave de API reciben 403, y sin sesión, 401", async () => {
      const ana = await h.createPerson("Ana");
      const device = await h.pair(ana);
      const { key } = await h.createKey(ana);
      for (const bearer of [device.accessToken, key]) {
        expect((await h.call("DELETE", REMOVE, { password: PASSWORD, memberName: "keep" }, { bearer })).status).toBe(403);
        expect((await h.call("GET", "/api/v1/me/removal-check", undefined, { bearer })).status).toBe(403);
      }
      expect((await h.call("DELETE", REMOVE, { password: PASSWORD, memberName: "keep" })).status).toBe(401);
      expect(await exists(ana)).toBe(true);
    });
  });

  describe("lo que lo impide", () => {
    it("RF-NUC-17 (única propietaria): 409 SOLE_OWNER con los hogares, también los archivados y aunque esté sola; un propietario que ya se fue no cuenta, y a alguien sin cuenta no se le puede ceder", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const alone = await h.createHousehold(ana, "Sola");
      const archived = await h.createHousehold(ana, "Archivado");
      await h.join(archived, eva);
      await db().updateTable("core_household").set({ status: "ARCHIVED" }).where("id", "=", archived).execute();
      const ghosts = await h.createHousehold(ana, "Fantasmas", "GROUP");
      await db().insertInto("core_member").values({ id: createId(), householdId: ghosts, userId: null, displayName: "Sin cuenta", role: "MEMBER" }).execute();
      await db().updateTable("core_member").set({ status: "LEFT", role: "OWNER" }).where("id", "=", await h.join(ghosts, eva)).execute();
      const fine = await h.createHousehold(ana, "Compartido");
      await h.join(fine, eva, "OWNER");

      const view = await check(ana);
      expect(view.blockers).toEqual([
        { id: alone, name: "Sola", canTransfer: false },
        { id: archived, name: "Archivado", canTransfer: true },
        { id: ghosts, name: "Fantasmas", canTransfer: false },
      ]);
      expect(view.sharedHouseholds).toEqual([{ id: fine, name: "Compartido" }]);
      const everything = await dumpTables((name) => !["core_session", "core_user", "core_rate_limit"].includes(name));
      const reply = await remove(ana);
      expect([reply.status, reply.json.code]).toEqual([409, "SOLE_OWNER"]);
      expect(reply.json.data).toEqual({ households: [{ id: alone, name: "Sola" }, { id: archived, name: "Archivado" }, { id: ghosts, name: "Fantasmas" }] });
      expect(await dumpTables((name) => !["core_session", "core_user", "core_rate_limit"].includes(name))).toEqual(everything);
      expect(await exists(ana)).toBe(true);
    });

    it("RF-NUC-17 (último administrador): 409 LAST_ADMIN; un administrador desactivado o que aún no puede entrar no cuenta; con otro, se borra", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      await db().updateTable("core_user").set({ isInstanceAdmin: false }).execute();
      await db().updateTable("core_user").set({ isInstanceAdmin: true }).where("id", "in", [ana.id, eva.id]).execute();
      await db().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", eva.id).execute();
      expect(await check(ana)).toMatchObject({ lastAdmin: true });
      const reply = await remove(ana);
      expect([reply.status, reply.json.code]).toEqual([409, "LAST_ADMIN"]);
      expect(await exists(ana)).toBe(true);
      await db().updateTable("core_user").set({ disabledAt: null }).where("id", "=", eva.id).execute();
      expect(await check(ana)).toMatchObject({ lastAdmin: false });
      removed(await remove(ana));
    });
  });

  describe("a la vez", () => {
    it("RF-NUC-17 (doble envío): de dos borrados a la vez, uno borra y el otro se queda sin sesión", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const casa = await h.createHousehold(eva, "Casa");
      await h.join(casa, ana);
      const replies = await Promise.all([remove(ana), remove(ana)]);
      expect(replies.map((reply) => reply.status).sort(), replies.map((reply) => reply.text).join()).toEqual([200, 401]);
      expect(await exists(ana)).toBe(false);
      expect(await db().selectFrom("core_activity").select("id").where("householdId", "=", casa).where("event", "=", "core.member.left").execute()).toHaveLength(1);
    });

    it("RF-NUC-17 (dos propietarios, dos administradores): si los dos únicos se borran a la vez, solo uno lo consigue y el hogar no se queda sin propietario ni la instancia sin administrador", async () => {
      for (const mode of ["owner", "admin"] as const) {
        const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
        await db().updateTable("core_user").set({ isInstanceAdmin: false }).execute();
        if (mode === "admin") await db().updateTable("core_user").set({ isInstanceAdmin: true }).where("id", "in", [ana.id, eva.id]).execute();
        else await h.join(await h.createHousehold(ana, "A medias"), eva, "OWNER");
        const replies = await Promise.all([remove(ana), remove(eva)]);
        expect(replies.map((reply) => reply.status).sort(), replies.map((reply) => reply.text).join()).toEqual([200, 409]);
        expect(replies.find((reply) => reply.status === 409)?.json.code).toBe(mode === "owner" ? "SOLE_OWNER" : "LAST_ADMIN");
      }
    });

    it("RF-NUC-17 (única propietaria): otra persona propietaria con la cuenta desactivada no cuenta, tampoco si la desactivan a la vez", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const casa = await h.createHousehold(ana, "Casa");
      await h.join(casa, eva, "OWNER");
      expect((await check(ana)).blockers).toEqual([]);
      const disabling = await holdInTransaction((trx) => trx.updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", eva.id).execute());
      const waiting = remove(ana);
      await waitForLockWaiters(1);
      await disabling.release();
      const refused = await waiting;
      expect([refused.status, refused.json.code]).toEqual([409, "SOLE_OWNER"]);
      expect((await check(ana)).blockers).toEqual([{ id: casa, name: "Casa", canTransfer: false }]);
      expect(await exists(ana)).toBe(true);
    });

    it("RF-NUC-17 (carrera): si mientras espera le ceden la propiedad, la ascienden a administradora o entra en otro hogar, decide con lo nuevo", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const casa = await h.createHousehold(eva, "Casa");
      const member = await h.join(casa, ana);
      // Le ceden la propiedad con el hogar bloqueado, como hace `transferOwnership`.
      const transfer = await holdInTransaction(async (trx) => {
        await trx.selectFrom("core_household").select("id").where("id", "=", casa).forUpdate().execute();
        await trx.updateTable("core_member").set({ role: "OWNER" }).where("id", "=", member).execute();
        await trx.updateTable("core_member").set({ role: "ADMIN" }).where("id", "=", await h.memberId(casa, eva)).execute();
      });
      const waiting = remove(ana);
      await waitForLockWaiters(1);
      await transfer.release();
      const refused = await waiting;
      expect([refused.status, refused.json.code]).toEqual([409, "SOLE_OWNER"]);
      expect(await exists(ana)).toBe(true);

      await db().updateTable("core_member").set({ role: "OWNER" }).where("householdId", "=", casa).execute();
      await db().updateTable("core_user").set({ isInstanceAdmin: false }).execute();
      const promotion = await holdInTransaction((trx) => trx.updateTable("core_user").set({ isInstanceAdmin: true }).where("id", "=", ana.id).execute());
      const second = remove(ana);
      await waitForLockWaiters(1);
      await promotion.release();
      const last = await second;
      expect([last.status, last.json.code]).toEqual([409, "LAST_ADMIN"]);

      await db().updateTable("core_user").set({ isInstanceAdmin: false }).execute();
      const other = await h.createHousehold(eva, "Otro");
      const late = createId();
      const joining = await holdInTransaction(async (trx) => {
        await trx.selectFrom("core_household").select("id").where("id", "=", other).forUpdate().execute();
        await trx.insertInto("core_member").values({ id: late, householdId: other, userId: ana.id, displayName: "Ana", role: "MEMBER" }).execute();
      });
      const third = remove(ana);
      await waitForLockWaiters(1);
      await joining.release();
      removed(await third);
      expect(await memberRow(late)).toMatchObject({ userId: null, status: "LEFT" });
    });

    it("RF-NUC-17 (carrera): si cambian la contraseña o cierran la sesión mientras espera, no se borra", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      for (const person of [ana, eva]) {
        const change = await holdInTransaction(async (trx) => {
          await trx.selectFrom("core_user").select("id").where("id", "=", person.id).forUpdate().execute();
          if (person === ana) await trx.updateTable("core_account").set({ password: "$2a$10$abcdefghijklmnopqrstuuPhVWcC9y3nmHqKQ9bqP5yCq6n1sYb2e" }).where("userId", "=", ana.id).execute();
          else await trx.deleteFrom("core_session").where("userId", "=", eva.id).execute();
        });
        const waiting = remove(person);
        await waitForLockWaiters(1);
        await change.release();
        const reply = await waiting;
        expect(reply.status, reply.text).toBe(person === ana ? 403 : 401);
        expect(await exists(person)).toBe(true);
      }
    });

    it("RF-NUC-17 (bloqueo que no se suelta): cede en vez de quedarse esperando y no deja nada a medias", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const casa = await h.createHousehold(eva, "Casa");
      const member = await h.join(casa, ana);
      const held = await holdInTransaction((trx) => trx.selectFrom("core_household").select("id").where("id", "=", casa).forUpdate().execute());
      const reply = await remove(ana);
      await held.release();
      expect([reply.status, reply.json.code]).toEqual([409, "CONFLICT"]);
      expect(await memberRow(member)).toMatchObject({ userId: ana.id, status: "ACTIVE" });
      removed(await remove(ana));
    }, 30_000);

    it("RF-NUC-17 (concurrencia real): usar la aplicación, renovar el dispositivo con un token retirado y crear gastos mientras se borra no da errores internos ni descuadra nada", async () => {
      for (let round = 0; round < 3; round += 1) {
        const { ana, eva, casa, m } = await fullLife();
        const device = await h.pair(ana);
        await h.refresh(device.refreshToken);
        await db().updateTable("core_device").set({ prevRefreshValidUntil: new Date(0) }).where("id", "=", device.deviceId).execute();
        const participants = [{ memberId: m.ana }, { memberId: m.eva }];
        const [removal, ...others] = await Promise.all([
          remove(ana),
          h.refresh(device.refreshToken),
          h.as(eva).send("POST", H(casa, "/expenses/expenses"), { description: "Carrera", amountCents: 999, split: { strategy: "EQUAL", participants } }),
          h.as(ana).send("POST", H(casa, "/lists/lists"), { name: "Última" }),
          h.as(ana).send("DELETE", H(casa, `/members/${m.ana}`)),
          h.openSession(ana.email).catch(() => "sin sesión"),
        ]);
        removed(removal);
        for (const reply of others) if (typeof reply !== "string") expect(reply.status, reply.text).toBeLessThan(500);
        expect(await memberRow(m.ana)).toMatchObject({ userId: null });
        expect((await verifyLedger(db(), { households: [casa] })).reports.flatMap((report) => report.differences)).toEqual([]);
      }
    }, 60_000);

    it("RF-NUC-17, RF-GAS-08 (a la vez): borrar la cuenta mientras pasa un gasto a la casa no da errores internos: o queda en la casa, entero, o no pasa", async () => {
      for (let round = 0; round < 6; round += 1) {
        const { ana, eva, casa } = await fullLife();
        const personal = (await h.personalHousehold(ana)).householdId;
        const create = async (description: string) => (await h.as(ana).ok("POST", H(personal, "/expenses/expenses"), { description, amountCents: 1234 })).json.id as string;
        const ids = [await create("Pasado 1"), await create("Pasado 2")];
        const [removal, ...moves] = await Promise.all([remove(ana), ...ids.map((id) => h.as(ana).send("POST", H(personal, `/expenses/expenses/${id}/share`), { targetHouseholdId: casa }))]);
        for (const reply of moves) expect([200, 401, 404], reply.text).toContain(reply.status);
        removed(removal);
        const items = (await h.as(eva).ok("GET", H(casa, "/expenses/expenses?limit=100"))).json.items as Array<{ description: string }>;
        expect(items.filter((item) => item.description.startsWith("Pasado"))).toHaveLength(moves.filter((reply) => reply.status === 200).length);
        expect((await verifyLedger(db(), { households: [casa] })).reports.flatMap((report) => report.differences)).toEqual([]);
        expect(await db().selectFrom("core_household").select("id").where("id", "=", personal).execute()).toEqual([]);
      }
    }, 60_000);

    it("RF-NUC-17 (Pool): borrar la cuenta no pide una segunda conexión con la transacción abierta", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      await h.join(await h.createHousehold(eva, "Casa"), ana);
      await settleLastSeen();
      removed(await withSingleConnection(() => remove(ana)));
    });
  });
});
