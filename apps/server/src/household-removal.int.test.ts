import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { configureHouseholdRemoval, householdFilesPurgeJob, purgeHouseholdFiles, REMOVAL_DELAY_MS, REMOVAL_GRACE_MS, removeDueHouseholds, type HouseholdRemovalConfig } from "@/core/household-removal";
import { ExportStorage, runExports } from "@/core/export";
import { LocalStorage } from "@/core/attachments";
import { logger } from "@/core/kernel";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, waitForLockWaiters } from "@/core/testing/integration";
import { H, PASSWORD, startHouseholdServer, type HouseholdServer, type Person } from "./household.harness";

// RF-NUC-28 de extremo a extremo: el arranque real, PostgreSQL y un disco de verdad.

const HOUR = 3_600_000;
const signal = new AbortController().signal;

describe.skipIf(!integrationDatabaseAvailable())("borrar un hogar (HTTP, PostgreSQL y disco)", () => {
  let server: HouseholdServer;
  let olga: Person;
  let adela: Person;
  let mario: Person;
  let ajeno: Person;
  const enqueued: string[] = [];

  const useQueue = (enqueue: HouseholdRemovalConfig["enqueue"] = async (job) => (enqueued.push(job), "id")) =>
    configureHouseholdRemoval({ attachments: new LocalStorage(server.dataDir), exports: new ExportStorage(server.dataDir), enqueue });
  const exists = async (id: string) => (await integrationDb().selectFrom("core_household").select("id").where("id", "=", id).executeTakeFirst()) !== undefined;
  const remove = (user: Person, id: string, body: Record<string, unknown> = { confirmName: "Casa", password: PASSWORD }) => user.send("DELETE", H(id), body);
  /** El trabajo que borra los hogares con el plazo vencido, como si ya hubieran pasado los 7 días. */
  const whenDue = () => removeDueHouseholds({ now: new Date(Date.now() + REMOVAL_DELAY_MS + 1000) });
  const removals = () => integrationDb().selectFrom("core_household_removal").selectAll().execute();
  const events = (user: Person, kind: string) => integrationDb().selectFrom("core_security_event").select(["kind", "detail", "ip"]).where("userId", "=", user.id).where("kind", "=", kind).execute();
  const file = (kind: "attachments" | "exports", householdId: string, rest: string) => {
    const target = path.join(server.dataDir, kind, householdId, rest);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "contenido");
    return target;
  };
  /** Casa de Olga (OWNER), Adela (ADMIN) y Mario (MEMBER). */
  async function house(name = "Casa"): Promise<string> {
    const id = await server.household(olga, name);
    await server.join(id, adela, "ADMIN");
    await server.join(id, mario, "MEMBER");
    return id;
  }

  beforeAll(async () => {
    server = await startHouseholdServer("fogarr_hh_removal");
    [olga, adela, mario, ajeno] = [await server.person("Olga"), await server.person("Adela"), await server.person("Mario"), await server.person("Ajeno")];
  });
  afterAll(() => server?.stop());
  beforeEach(async () => {
    enqueued.length = 0;
    useQueue();
    await server.forgetRateLimits();
    await integrationDb().deleteFrom("core_household_removal").execute();
    await integrationDb().deleteFrom("core_notification").execute();
    // Los que dejaron a la espera las pruebas anteriores.
    await integrationDb().deleteFrom("core_household").where("removalDueAt", "is not", null).execute();
  });

  it("RF-NUC-28: se cierra en el acto, 404 para todos, con aviso a los demás en su hogar personal; al vencer el plazo se borra con sus gastos y queda en el historial de quien lo pidió", async () => {
    const info = vi.spyOn(logger, "info");
    const id = await house();
    const expense = await olga.send("POST", H(id, "/expenses/expenses"), { description: "Compra", amountCents: 1001 });
    expect(expense.status, expense.text).toBe(201);
    const key = await adela.send("POST", "/api/v1/me/api-keys", { name: "Guion", householdId: id });
    expect(key.status, key.text).toBe(201);
    await integrationDb().deleteFrom("core_security_event").where("kind", "like", "household.%").execute();

    // Los espacios de los extremos no cuentan.
    const reply = await remove(olga, id, { confirmName: "  Casa ", password: PASSWORD });
    expect([reply.status, reply.json]).toEqual([200, { id, removed: true, dueAt: expect.any(String) }]);
    expect(Date.parse(String(reply.json["dueAt"])) - Date.now()).toBeGreaterThan(REMOVAL_DELAY_MS - 60_000);

    for (const user of [olga, adela, mario, ajeno]) {
      expect((await user.send("GET", H(id))).status).toBe(404);
      expect((await user.send("GET", H(id, "/expenses/expenses"))).status).toBe(404);
      expect((await remove(user, id)).status).toBe(404);
    }
    expect((await server.call("GET", H(id), undefined, { authorization: `Bearer ${String(key.json["key"] ?? key.json["token"])}` })).status).toBe(404);

    const notices = await integrationDb().selectFrom("core_notification").select(["householdId", "type", "params"]).where("type", "like", "core.%").orderBy("householdId").execute();
    expect(notices).toEqual([adela.personal, mario.personal].sort().map((householdId) => ({ householdId, type: "core.account.householdRemovalScheduled", params: { household: "Casa", date: expect.any(Number) } })));
    const inbox = await mario.send("GET", H(mario.personal, "/notifications"));
    expect(inbox.json["items"]).toEqual([expect.objectContaining({ title: "Se va a borrar el hogar «Casa»", path: null })]);
    expect(JSON.stringify(inbox.json["items"])).toMatch(/se borrará el \d+ de \p{L}+ de \d{4}/u);
    expect(await events(olga, "household.removalRequested")).toEqual([{ kind: "household.removalRequested", detail: { household: "Casa" }, ip: expect.any(String) }]);

    // Un minuto antes no; al vencer, sí, y una sola vez.
    expect(await removeDueHouseholds({ now: new Date(Date.parse(String(reply.json["dueAt"])) - 60_000) })).toEqual({ removed: 0, failed: 0 });
    expect([await exists(id), await removals(), enqueued]).toEqual([true, [], []]);
    expect(await whenDue()).toEqual({ removed: 1, failed: 0 });
    expect(await whenDue()).toEqual({ removed: 0, failed: 0 });
    expect(await exists(id)).toBe(false);
    expect(await integrationDb().selectFrom("core_notification").select("id").where("type", "like", "core.%").execute(), "sin un segundo aviso").toHaveLength(2);

    expect(await events(olga, "household.deleted")).toEqual([{ kind: "household.deleted", detail: { household: "Casa" }, ip: null }]);
    expect((await events(adela, "apiKey.revoked")).at(-1)?.detail).toEqual({ apiKeyId: key.json["id"], reason: "HOUSEHOLD_DELETED" });
    expect((await removals()).map((row) => row.removedHouseholdId)).toEqual([id]);
    expect(enqueued).toEqual(["core.household.purgeFiles"]);
    const logged = info.mock.calls.filter(([, message]) => message === "hogar borrado al vencer su plazo");
    expect(logged).toEqual([[{ householdId: id }, "hogar borrado al vencer su plazo"]]);
    info.mockRestore();
  });

  it("RF-NUC-28: solo un OWNER; ADMIN y MEMBER, 403, y quien no es del hogar, 404. Nadie gasta un intento de contraseña", async () => {
    const id = await house();
    for (const [user, status] of [[adela, 403], [mario, 403], [ajeno, 404]] as const) {
      expect((await remove(user, id)).status, user.name).toBe(status);
      expect((await remove(user, id, { confirmName: "Casa", password: "mala-contraseña" })).status, user.name).toBe(status);
    }
    expect((await server.call("DELETE", H(id), { confirmName: "Casa", password: PASSWORD })).status).toBe(401);
    expect(await exists(id)).toBe(true);
    expect(await integrationDb().selectFrom("core_rate_limit").select("key").where("key", "like", "identity-confirmation:%").execute()).toEqual([]);
  });

  it("RF-NUC-28: una clave de API de un OWNER no puede borrarlo", async () => {
    const id = await house();
    const key = await olga.send("POST", "/api/v1/me/api-keys", { name: "Guion" });
    const reply = await server.call("DELETE", H(id), { confirmName: "Casa", password: PASSWORD }, { authorization: `Bearer ${String(key.json["key"] ?? key.json["token"])}` });
    expect(reply.status, reply.text).toBe(403);
    expect(await exists(id)).toBe(true);
  });

  it("RF-NUC-28: el nombre se escribe igual, con sus mayúsculas; un error ahí no gasta un intento, una contraseña mala sí", async () => {
    const id = await house();
    for (const confirmName of ["", "casa", "Casa 2", "Cas"]) {
      const reply = await remove(olga, id, { confirmName, password: PASSWORD });
      expect([reply.status, reply.code], confirmName).toEqual([422, "CONFIRM_NAME_MISMATCH"]);
    }
    expect(await integrationDb().selectFrom("core_rate_limit").select("key").where("key", "=", `identity-confirmation:${olga.id}`).execute()).toEqual([]);
    const wrong = await remove(olga, id, { confirmName: "Casa", password: "mala-contraseña" });
    expect([wrong.status, wrong.code]).toEqual([403, "PASSWORD_INCORRECT"]);
    const missing = await remove(olga, id, { confirmName: "Casa" });
    expect([missing.status, missing.code]).toEqual([403, "CONFIRMATION_REQUIRED"]);
    expect(await exists(id)).toBe(true);
  });

  it("RF-NUC-28: el hogar personal no se borra por separado; uno archivado o saldando cuentas, sí", async () => {
    const personal = await remove(olga, olga.personal, { confirmName: "Personal", password: PASSWORD });
    expect([personal.status, personal.code]).toEqual([409, "POLICY_NOT_ALLOWED"]);
    for (const status of ["ARCHIVED", "SETTLING"] as const) {
      const id = await house();
      expect((await olga.send("POST", H(id, "/status"), { status })).status).toBe(200);
      expect((await remove(olga, id)).status, status).toBe(200);
    }
  });

  it("RF-NUC-28 (carreras): dos borrados a la vez, uno; y si al llegar el turno ya no es OWNER o el hogar se llama de otra forma, no se borra", async () => {
    const twice = await house();
    const replies = await Promise.all([remove(olga, twice), remove(olga, twice)]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 404]);

    const cases = [
      { patch: "role", expected: [403, "FORBIDDEN"] },
      { patch: "name", expected: [422, "CONFIRM_NAME_MISMATCH"] },
      { patch: "left", expected: [404, "NOT_FOUND"] },
    ] as const;
    for (const { patch, expected } of cases) {
      const id = await house();
      const held = await holdInTransaction(async (trx) => {
        await trx.selectFrom("core_household").select("id").where("id", "=", id).forUpdate().execute();
        if (patch === "name") await trx.updateTable("core_household").set({ name: "Otra" }).where("id", "=", id).execute();
        else await trx.updateTable("core_member").set(patch === "role" ? { role: "ADMIN" } : { status: "LEFT" }).where("householdId", "=", id).where("userId", "=", olga.id).execute();
      });
      const pending = remove(olga, id);
      await waitForLockWaiters(1);
      await held.release();
      const reply = await pending;
      expect([reply.status, reply.code], patch).toEqual(expected);
      expect(await exists(id), patch).toBe(true);
    }
  });

  it("RF-NUC-28 (interbloqueo): si se cruza con una escritura que ya tiene un gasto, se resuelve y el hogar acaba borrado", async () => {
    const id = await house();
    const list = createId();
    await integrationDb().insertInto("pets_pet").values({ id: list, householdId: id, name: "Nube", speciesKey: "cat" }).execute();
    expect((await remove(olga, id)).status).toBe(200);
    let touch: () => void = () => undefined;
    const touched = new Promise<void>((resolve) => (touch = resolve));
    // Tiene una fila del hogar y, cuando el borrado ya la espera, pide el hogar: cada uno espera al otro.
    const crossing = integrationDb()
      .transaction()
      .execute(async (trx) => {
        await trx.updateTable("pets_pet").set({ name: "Nieve" }).where("id", "=", list).execute();
        touch();
        await waitForLockWaiters(1);
        await trx.selectFrom("core_household").select("id").where("id", "=", id).forUpdate().execute();
      })
      .catch((error: unknown) => error);
    await touched;
    expect((await whenDue()).failed).toBe(0);
    await crossing;
    expect(await exists(id)).toBe(false);
  });

  it("RF-NUC-28 (escritura en vuelo): la que esperaba mientras se borraba el hogar responde 404, no 500, y no deja nada", async () => {
    const id = await house();
    const held = await holdInTransaction((trx) => trx.deleteFrom("core_household").where("id", "=", id).execute());
    const pending = adela.send("POST", H(id, "/lists/lists"), { name: "Compra" });
    await waitForLockWaiters(1);
    await held.release();
    const reply = await pending;
    expect([reply.status, reply.code], reply.text).toEqual([404, "NOT_FOUND"]);
    expect(await integrationDb().selectFrom("lists_list").select("id").where("householdId", "=", id).execute()).toEqual([]);
  });

  it("RF-NUC-28 (ficheros): se borran los suyos y solo los suyos; la anotación espera una hora por si había una subida en vuelo", async () => {
    const [id, neighbour] = [await house(), await house("Vecina")];
    const mine = [file("attachments", id, "2026/12/aaaaaaaaaa.webp"), file("exports", id, "bbbbbbbbbb.zip")];
    const theirs = [file("attachments", neighbour, "2026/12/cccccccccc.webp"), file("exports", neighbour, "dddddddddd.zip"), file("attachments", ".tmp", "resto"), file("attachments", "sin_apuntar_1", "x")];
    expect((await remove(olga, id)).status).toBe(200);
    expect(mine.every((target) => existsSync(target)), "la petición no toca el disco").toBe(true);
    expect(await purgeHouseholdFiles({ now: new Date(), signal }), "ni nada mientras dura el plazo").toEqual({ finished: 0, waiting: 0, failed: 0, alive: 0 });
    expect((await whenDue()).removed).toBe(1);
    await integrationDb().updateTable("core_household_removal").set({ removedAt: new Date() }).execute();

    const start = new Date();
    expect(await purgeHouseholdFiles({ now: start, signal })).toEqual({ finished: 0, waiting: 1, failed: 0, alive: 0 });
    expect(existsSync(path.join(server.dataDir, "attachments", id))).toBe(false);
    expect(existsSync(path.join(server.dataDir, "exports", id))).toBe(false);
    expect(await removals()).toHaveLength(1);

    // Una subida que terminó de escribir después del primer pase.
    const late = file("attachments", id, "2026/12/eeeeeeeeee.webp");
    expect(await purgeHouseholdFiles({ now: new Date(start.getTime() + REMOVAL_GRACE_MS), signal })).toEqual({ finished: 1, waiting: 0, failed: 0, alive: 0 });
    expect(existsSync(late)).toBe(false);
    expect(await removals()).toEqual([]);
    expect(theirs.every((target) => existsSync(target))).toBe(true);
  });

  it("RF-NUC-28 (ficheros): no toca un hogar que existe, no acepta un id que no lo parece, no sigue enlaces simbólicos y reintenta un fallo de disco", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const alive = await house();
    const kept = file("attachments", alive, "2026/12/aaaaaaaaaa.webp");
    const outside = path.join(server.dataDir, "fuera");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "ajeno.txt"), "no me toques");
    const linked = createId();
    symlinkSync(outside, path.join(server.dataDir, "attachments", linked));
    const nested = createId();
    file("exports", nested, "aaaaaaaaaa.zip");
    symlinkSync(outside, path.join(server.dataDir, "exports", nested, "enlace"));
    const removedAt = new Date(Date.now() - 2 * HOUR);
    await integrationDb()
      .insertInto("core_household_removal")
      .values([alive, "../fuera", "..", ".tmp", linked, nested].map((removedHouseholdId) => ({ removedHouseholdId, removedAt })))
      .execute();

    expect(await purgeHouseholdFiles({ now: new Date(), signal })).toEqual({ finished: 2, waiting: 0, failed: 3, alive: 1 });
    expect(existsSync(kept)).toBe(true);
    expect(readFileSync(path.join(outside, "ajeno.txt"), "utf8")).toBe("no me toques");
    expect(existsSync(path.join(server.dataDir, "attachments", linked))).toBe(false);
    expect(existsSync(path.join(server.dataDir, "exports", nested))).toBe(false);
    expect((await removals()).map((row) => row.removedHouseholdId).sort()).toEqual([alive, "..", "../fuera", ".tmp"].sort());

    await integrationDb().deleteFrom("core_household_removal").execute();
    await integrationDb().insertInto("core_household_removal").values({ removedHouseholdId: nested, removedAt }).execute();
    let broken = true;
    const attachments = { deleteHousehold: async () => { if (broken) throw new Error("EIO"); } };
    configureHouseholdRemoval({ attachments, exports: new ExportStorage(server.dataDir), enqueue: async () => null });
    const job = await householdFilesPurgeJob.handler();
    // Falla, para que la cola lo reintente, y conserva la anotación.
    await expect(job({}, { now: new Date(), signal } as Parameters<typeof job>[1])).rejects.toThrow(/purgeFiles/);
    expect(await removals()).toHaveLength(1);
    broken = false;
    await job({}, { now: new Date(), signal } as Parameters<typeof job>[1]);
    expect(await removals()).toEqual([]);
    error.mockRestore();
  });

  it("RF-NUC-28: con la cola parada o rota el hogar se borra igual y los ficheros quedan apuntados", async () => {
    useQueue(async () => {
      throw new Error("sin cola");
    });
    const id = await house();
    expect((await remove(olga, id)).status).toBe(200);
    expect((await whenDue()).removed).toBe(1);
    expect(await removals()).toHaveLength(1);
  });

  it("RF-NUC-28 (trabajos en curso): una exportación pedida antes no falla en bucle ni vuelve a crear nada", async () => {
    const id = await house();
    expect((await olga.send("POST", H(id, "/exports"))).status).toBe(202);
    // La exportación tiene la fila cogida (genera el ZIP) cuando el hogar desaparece.
    const ran = runExports({ now: new Date(), signal });
    const removed = await remove(olga, id);
    await whenDue();
    await ran;
    expect(removed.status).toBe(200);
    expect(await runExports({ now: new Date(), signal })).toBe(false);
    await purgeHouseholdFiles({ now: new Date(), signal });
    expect(existsSync(path.join(server.dataDir, "exports", id))).toBe(false);
    expect(await exists(id)).toBe(false);
  });
});
