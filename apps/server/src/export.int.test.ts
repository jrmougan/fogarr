import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { configureExports, ExportStorage, EXPORT_MAX_ATTEMPTS, EXPORT_TTL_MS, runExports, type ExportableModule } from "@/core/export";
import { runCleanup } from "@/core/maintenance";
import { integrationDatabaseAvailable, integrationDb, jobStates, seedReplicated, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { readZip } from "@/core/testing/zip";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// RF-NUC-134 de extremo a extremo: el arranque real, PostgreSQL y un disco de verdad. El ZIP se
// abre con un lector propio de las pruebas, distinto del escritor.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const HOUR = 3_600_000;

interface Reply {
  status: number;
  json: Record<string, unknown>;
  headers: Headers;
  bytes: Buffer;
}
interface User {
  id: string;
  email: string;
  cookie: string;
}
type Row = Record<string, unknown>;
type Document = Record<string, Row[]>;

describe.skipIf(!integrationDatabaseAvailable())("exportación de un hogar (HTTP, PostgreSQL y disco)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let dataDir = "";
  let ip = 0;
  let passwordHash = "";
  /** OWNER de Casa A, OWNER también de Casa A, MEMBER de Casa A, OWNER de Casa B. */
  let ana: User;
  let olga: User;
  let carlos: User;
  let berta: User;
  let casaA = "";
  let casaB = "";
  const members: Record<string, string> = {};

  const exportsRoot = () => path.join(dataDir, "exports");
  const zips = () =>
    existsSync(exportsRoot())
      ? readdirSync(exportsRoot(), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name)
      : [];
  const H = (householdId: string, rest: string) => `/api/v1/households/${householdId}${rest}`;

  async function request(method: string, url: string, user: User | null, body?: unknown): Promise<Reply> {
    const response = await app.request(url, {
      method,
      headers: {
        origin: ORIGIN,
        "x-forwarded-for": `198.51.100.${(ip += 1) % 250}`,
        ...(user ? { cookie: user.cookie } : {}),
        ...(method === "GET" ? {} : { "content-type": "application/json" }),
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
    } catch {
      // Un ZIP no es JSON.
    }
    return { status: response.status, json, headers: response.headers, bytes };
  }
  const ask = (user: User | null, household = casaA) => request("POST", H(household, "/exports"), user);
  const current = async (user: User, household = casaA) => (await request("GET", H(household, "/exports/current"), user)).json["export"] as Record<string, unknown>;
  const download = (user: User | null, id: string, household = casaA) => request("GET", H(household, `/exports/${id}/download`), user);
  const run = (now = new Date(), signal = new AbortController().signal) => runExports({ now, signal });
  const rowOf = (id: string) => integrationDb().selectFrom("core_household_export").selectAll().where("id", "=", id).executeTakeFirstOrThrow();

  /** Pide, genera, descarga y abre. */
  async function exported(user: User, household = casaA) {
    const asked = await ask(user, household);
    expect(asked.status, asked.bytes.toString()).toBe(202);
    await run();
    const id = String(asked.json["id"]);
    const reply = await download(user, id, household);
    expect(reply.status, reply.bytes.toString("utf8", 0, 300)).toBe(200);
    const entries = readZip(reply.bytes);
    const json = (name: string) => JSON.parse(String(entries.get(name))) as Document;
    return { id, reply, entries, json, everything: [...entries.values()].map(String).join("\n") + [...entries.keys()].join("\n") };
  }

  async function signIn(email: string): Promise<string> {
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `203.0.113.${(ip += 1) % 250}` },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    return String(response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`))).split(";")[0] as string;
  }
  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return { id, email, cookie: await signIn(email) };
  }
  async function join(user: User, name: string, role: MemberRole): Promise<void> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId: casaA, userId: user.id, displayName: name, role }).execute();
    members[name] = id;
  }

  /** Un adjunto con su fichero en disco y, si se pide, enlazado a una entidad. */
  async function attach(householdId: string, text: string, ref?: { module: string; type: string; id: string }, options: { deleted?: boolean; file?: boolean; name?: string } = {}) {
    const id = createId();
    const storageKey = `${householdId}/2026/12/${id}.pdf`;
    await integrationDb()
      .insertInto("core_attachment")
      .values({ id, householdId, storageKey, originalName: options.name ?? "factura.pdf", mimeType: "application/pdf", sizeBytes: Buffer.byteLength(text), sha256: "f".repeat(64), deletedAt: options.deleted ? new Date() : null })
      .execute();
    if (ref) {
      await integrationDb().insertInto("core_attachment_link").values({ id: createId(), householdId, attachmentId: id, refModule: ref.module, refType: ref.type, refId: ref.id, role: "document" }).execute();
    }
    if (options.file !== false) {
      const file = path.join(dataDir, "attachments", storageKey);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    return id;
  }
  async function list(householdId: string, name: string, visibility: "HOUSEHOLD" | "PRIVATE", ownerMemberId: string | null = null): Promise<string> {
    const id = createId();
    // A mano, como haría el importador: la sincronización del hogar se reinicia (`seedReplicated`).
    await seedReplicated([householdId], async (trx) => {
      await trx.insertInto("lists_list").values({ id, householdId, name, visibility, ownerMemberId: visibility === "PRIVATE" ? ownerMemberId : null, createdByMemberId: ownerMemberId }).execute();
      await trx.insertInto("lists_item").values({ id: createId(), householdId, listId: id, name: `Elemento de ${name}` }).execute();
    });
    return id;
  }
  const modulesOf = (override: (module: ExportableModule) => ExportableModule = (module) => module) => {
    configureExports({
      storage: new ExportStorage(dataDir),
      modules: registry.manifests.map(({ descriptor, providers }) => override({ id: descriptor.id, exporter: providers!.export! })),
      enqueue: async () => null,
    });
  };

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_export");
    dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-export-int-"));
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_PUSH: "off",
        FOGARR_DATA_DIR: dataDir,
      }),
    );
    app = createApp(deps);
    const setup = await request("POST", "/api/v1/setup", null, {
      name: "Ana", email: "ana@fogarr.test", password: PASSWORD, household: { name: "Casa A", timezone: "Europe/Madrid", currency: "EUR", locale: "es" },
    });
    expect(setup.status).toBe(201);
    casaA = String(setup.json["householdId"]);
    ana = { id: String(setup.json["userId"]), email: "ana@fogarr.test", cookie: await signIn("ana@fogarr.test") };
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    members["Ana"] = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaA).executeTakeFirstOrThrow()).id;
    olga = await createUser("Olga");
    carlos = await createUser("Carlos");
    berta = await createUser("Berta");
    await join(olga, "Olga", "OWNER");
    await join(carlos, "Carlos", "MEMBER");
    const created = await request("POST", "/api/v1/households", berta, { name: "Casa B", type: "HOME" });
    expect(created.status).toBe(201);
    casaB = String(created.json["id"]);
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    modulesOf();
    await integrationDb().deleteFrom("core_rate_limit").where("key", "like", "household-export%").execute();
    await integrationDb().deleteFrom("core_household_export").execute();
    await integrationDb().deleteFrom("core_notification").execute();
  });

  it("RF-NUC-134 (ZIP completo): manifest, core, un JSON por módulo —también desactivado— y los adjuntos, con sus cabeceras", async () => {
    await integrationDb().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", casaA).where("moduleId", "=", "lists").execute();
    const petId = createId();
    await integrationDb().insertInto("pets_pet").values({ id: petId, householdId: casaA, name: "Toby", speciesKey: "dog", updatedAt: new Date() }).execute();
    const pet = { module: "pets", type: "pet", id: petId };
    const good = await attach(casaA, "contenido de la factura", pet, { name: "../../etc/pass\u202ewd.pdf" });
    const gone = await attach(casaA, "sin fichero", pet, { file: false });
    const deleted = await attach(casaA, "borrado", pet, { deleted: true });
    const loose = await attach(casaA, "sin enlazar");

    const { id, reply, entries, json } = await exported(ana);
    await integrationDb().updateTable("core_household_module").set({ enabled: true }).where("householdId", "=", casaA).where("moduleId", "=", "lists").execute();

    expect(reply.headers.get("content-type")).toBe("application/zip");
    expect(reply.headers.get("content-disposition")).toMatch(/^attachment; filename="fogarr-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(reply.headers.get("cache-control")).toBe("private, no-store");
    expect(reply.headers.get("x-content-type-options")).toBe("nosniff");

    expect([...entries.keys()].sort()).toEqual([`attachments/${good}.pdf`, "core.json", "expenses.json", "lists.json", "maintenance.json", "manifest.json", "pets.json", "vehicles.json"]);
    expect(String(entries.get(`attachments/${good}.pdf`))).toBe("contenido de la factura");
    expect(json("manifest.json")).toMatchObject({
      format: "fogarr-household-export",
      formatVersion: 1,
      exportId: id,
      household: { id: casaA, name: "Casa A" },
      requestedByMemberId: members["Ana"],
      missingModules: [],
      attachments: { count: 1, missing: [gone] },
    });
    const core = json("core.json");
    expect(core["household"]).toMatchObject({ id: casaA, currency: "EUR" });
    expect(core["members"]?.map((member) => member["displayName"]).sort()).toEqual(["Ana", "Carlos", "Olga"]);
    expect(core["modules"]?.find((module) => module["moduleId"] === "lists")).toMatchObject({ enabled: false });
    expect(core["activity"]?.some((entry) => entry["event"] === "core.household.created")).toBe(true);
    expect(core["attachments"]?.map((item) => item["id"]).sort()).toEqual([good, gone].sort());
    const card = core["attachments"]?.find((item) => item["id"] === good);
    expect(card).toMatchObject({ path: `attachments/${good}.pdf`, originalName: "passwd.pdf" });
    expect(JSON.stringify(core)).not.toContain(deleted);
    expect(JSON.stringify(core)).not.toContain(loose);
    expect(json("pets.json")["pets"]).toHaveLength(1);
    // Nada a medias en el disco.
    expect(zips()).toEqual([`${id}.zip`]);
  });

  it("RF-NUC-134, RF-LIS-34 (lo que no sale): ni listas privadas ajenas, ni su actividad de cuando eran del hogar, ni secretos, ni datos de otro hogar", async () => {
    const mine = await list(casaA, "Secreta de Ana", "PRIVATE", members["Ana"]);
    const hers = await list(casaA, "Sorpresa de Olga", "HOUSEHOLD", members["Olga"]);
    const foreign = await list(casaB, "Compra de Berta", "HOUSEHOLD");
    const log = (householdId: string, refId: string, name: string) =>
      integrationDb()
        .insertInto("core_activity")
        .values({ id: createId(), householdId, event: "lists.list.created", actorKind: "user", refModule: "lists", refType: "list", refId, summaryKey: "lists.activity.list.created", summaryParams: JSON.stringify({ name }) })
        .execute();
    await log(casaA, hers, "Sorpresa de Olga");
    // Sin constancia de que se borrara a la vista de todos, no sale: falla en cerrado.
    await log(casaA, createId(), "Lista sin rastro");
    // Por la API: una borrada siendo del hogar conserva su historia; una borrada siendo privada, no.
    const viaApi = async (name: string, hide: boolean) => {
      const created = await request("POST", H(casaA, "/lists/lists"), olga, { name, type: "SHOPPING", visibility: "HOUSEHOLD" });
      expect(created.status, created.bytes.toString()).toBe(201);
      const url = H(casaA, `/lists/lists/${String(created.json["id"])}`);
      if (hide) expect((await request("PATCH", url, olga, { visibility: "PRIVATE" })).status).toBe(200);
      expect((await request("DELETE", url, olga)).status).toBe(200);
      return String(created.json["id"]);
    };
    await viaApi("Lista ya borrada", false);
    const ghost = await viaApi("Borrada siendo privada", true);
    await seedReplicated([casaA], (trx) => trx.updateTable("lists_list").set({ visibility: "PRIVATE", ownerMemberId: members["Olga"]! }).where("id", "=", hers).execute());
    // Un recordatorio, un coste y un adjunto que cuelgan de la lista que no se ve.
    await integrationDb().insertInto("core_reminder").values({ id: createId(), householdId: casaA, refModule: "lists", refType: "list", refId: hers, kind: "custom", title: "Regalo oculto", dueDate: "2030-01-01" }).execute();
    await integrationDb().insertInto("core_reminder").values({ id: createId(), householdId: casaA, kind: "custom", title: "Recordatorio suelto", dueDate: "2030-01-01" }).execute();
    const hiddenFile = await attach(casaA, "adjunto oculto", { module: "lists", type: "list", id: hers });
    await integrationDb().updateTable("core_member").set({ preferences: JSON.stringify({ secreta: "preferencia-personal" }) }).where("id", "=", members["Olga"]!).execute();

    const byAna = await exported(ana);
    expect(byAna.json("lists.json")["lists"]?.map((row) => row["id"])).toContain(mine);
    expect(byAna.everything).toContain("Elemento de Secreta de Ana");
    expect(byAna.everything).toContain("Lista ya borrada");
    expect(byAna.everything).toContain("Recordatorio suelto");
    for (const forbidden of [
      ghost, "Borrada siendo privada", "Lista sin rastro", hers, "Sorpresa de Olga", "Regalo oculto", hiddenFile, "adjunto oculto",
      foreign, "Compra de Berta", casaB, "Casa B",
      "@fogarr.test", ana.id, olga.id, passwordHash, "f".repeat(64), "preferencia-personal", "storageKey", dataDir,
    ]) {
      expect(byAna.everything.includes(forbidden), forbidden).toBe(false);
    }
    // Y al revés: Olga se lleva la suya y no ve la de Ana.
    const byOlga = await exported(olga);
    expect(byOlga.everything).toContain("Elemento de Sorpresa de Olga");
    expect(byOlga.everything).not.toContain("Secreta de Ana");
    // Ni para quien era su dueña.
    expect(byOlga.everything).toContain("Lista ya borrada");
    for (const gone of [ghost, "Borrada siendo privada", "Lista sin rastro"]) expect(byOlga.everything.includes(gone), gone).toBe(false);
  });

  it("RF-NUC-134 (recordatorios y costes): salen la serie con su historial, el título por clave del módulo y el coste con su gasto, también el imputado; lo de un módulo que no se ve, no", async () => {
    await seedExpenses({ db: integrationDb() });
    const created = await request("POST", H(casaA, "/reminders"), ana, {
      title: "Revisar la caldera", notes: "Llamar antes", dueDate: "2030-01-31", recurrence: { unit: "MONTH", every: 1, anchor: "DUE" }, assigneeMemberIds: [members["Carlos"]],
    });
    expect(created.status, created.bytes.toString()).toBe(201);
    const first = String(created.json["id"]);
    const closed = await request("POST", H(casaA, `/reminders/${first}/complete`), ana, { completedOn: "2026-01-30" });
    expect(closed.status, closed.bytes.toString()).toBe(200);
    const next = String((closed.json["next"] as Row)["id"]);

    const vehicleId = createId();
    await integrationDb().insertInto("vehicles_vehicle").values({ id: vehicleId, householdId: casaA, type: "CAR", name: "Coche" }).execute();
    const fromModule = createId();
    await integrationDb()
      .insertInto("core_reminder")
      .values({
        id: fromModule, householdId: casaA, refModule: "vehicles", refType: "vehicle", refId: vehicleId, kind: "vehicles.itv",
        titleKey: "vehicles.reminder.itv", titleParams: JSON.stringify({ name: "Coche" }), dedupeKey: "clave-interna-itv", dueAt: new Date("2030-05-01T08:00:00Z"),
      })
      .execute();
    const cost = (sourceType: string, sourceId: string, description: string) => {
      const id = createId();
      return integrationDb()
        .insertInto("core_cost")
        .values({
          id, householdId: casaA, sourceModule: "vehicles", sourceType, sourceId, subjectModule: "vehicles", subjectType: "vehicle", subjectId: vehicleId,
          amountCents: 5_050, currency: "EUR", date: "2026-01-10", description, paidByMemberId: members["Ana"]!,
        })
        .execute()
        .then(() => id);
    };
    const linked = await cost("vehicle", vehicleId, "Seguro del coche");
    await cost("refuel", createId(), "Origen que no se exporta");
    // Imputados (RF-NUC-174): sale el de una entidad que se ve, aunque su gasto se borrara; el de otra, no.
    const allocated = createId();
    const hiddenAllocated = createId();
    for (const [id, subjectId] of [[allocated, vehicleId], [hiddenAllocated, createId()]] as const) {
      await integrationDb()
        .insertInto("core_cost")
        .values({ id, householdId: casaA, sourceModule: "expenses", sourceType: "expense", sourceId: createId(), subjectModule: "vehicles", subjectType: "vehicle", subjectId, amountCents: 900, currency: "EUR", date: "2026-01-11", description: "Limpiaparabrisas", status: "DETACHED" })
        .execute();
    }
    const link = await request("POST", H(casaA, "/costs/link"), ana, { costIds: [linked] });
    expect(link.json, link.bytes.toString()).toMatchObject({ linked: [linked], failed: [] });

    const { json, everything } = await exported(ana);
    const core = json("core.json");
    const reminder = (id: string) => core["reminders"]?.find((row) => row["id"] === id);
    expect(reminder(first)).toMatchObject({ title: "Revisar la caldera", notes: "Llamar antes", status: "DONE", completedOn: "2026-01-30", dueDate: "2030-01-31", anchorDate: "2030-01-31", recurrence: { unit: "MONTH", every: 1, anchor: "DUE" } });
    expect(reminder(next)).toMatchObject({ status: "PENDING", dueDate: "2030-02-28", anchorDate: "2030-01-31", seriesId: reminder(first)?.["seriesId"] });
    expect(reminder(first)?.["seriesId"]).toEqual(expect.any(String));
    expect(core["reminderAssignees"]).toEqual(expect.arrayContaining([first, next].map((reminderId) => ({ reminderId, memberId: members["Carlos"] }))));
    expect(reminder(fromModule)).toMatchObject({ title: null, titleKey: "vehicles.reminder.itv", titleParams: { name: "Coche" }, refId: vehicleId });

    const exportedCost = core["costs"]?.find((row) => row["id"] === linked);
    expect(exportedCost).toMatchObject({ status: "LINKED", providerModule: "expenses", amountCents: 5_050, subjectId: vehicleId });
    expect(core["costs"]?.find((row) => row["id"] === allocated)).toMatchObject({ sourceModule: "expenses", status: "DETACHED", subjectId: vehicleId });
    expect(everything.includes(hiddenAllocated)).toBe(false);
    const expense = json("expenses.json")["expenses"]?.find((row) => row["id"] === exportedCost?.["providerRefId"]);
    expect(expense).toMatchObject({ originModule: "vehicles", originType: "vehicle", originId: vehicleId, amountCents: 5_050, paidByMemberId: members["Ana"] });
    for (const forbidden of ["Origen que no se exporta", "clave-interna-itv", "noticedUntil", "dedupeKey"]) expect(everything.includes(forbidden), forbidden).toBe(false);
  });

  it("RF-NUC-134, RF-NUC-15, RF-NUC-16 (secretos de la cuenta): no sale nada del segundo factor, de los códigos de recuperación ni del vínculo SSO", async () => {
    const twoFactor = createId();
    const oidc = createId();
    await integrationDb().insertInto("core_two_factor").values({ id: twoFactor, userId: ana.id, secret: "secreto-totp-cifrado", backupCodes: JSON.stringify(["hmac-de-recuperacion"]), verified: true, lastUsedStep: 58_123_456 }).execute();
    await integrationDb()
      .insertInto("core_account")
      .values({ id: oidc, userId: ana.id, accountId: "https://idp.test#sujeto-oidc", providerId: "oidc", accessToken: "acceso-oidc", refreshToken: "refresco-oidc", idToken: "identidad-oidc" })
      .execute();
    await integrationDb().updateTable("core_user").set({ twoFactorEnabled: true }).where("id", "=", ana.id).execute();
    try {
      // También en el hogar personal, donde solo está quien tiene la cuenta.
      const personal = await integrationDb().selectFrom("core_household").select("id").where("type", "=", "PERSONAL").where("createdByUserId", "=", ana.id).executeTakeFirstOrThrow();
      for (const household of [casaA, personal.id]) {
        const { everything } = await exported(ana, household);
        for (const forbidden of [
          twoFactor, oidc, ana.id, "secreto-totp", "hmac-de-recuperacion", "58123456", "sujeto-oidc", "idp.test", "acceso-oidc", "refresco-oidc", "identidad-oidc",
          "twoFactor", "two_factor", "backupCodes", "providerId", "accountId\":\"http",
        ]) {
          expect(everything.includes(forbidden), forbidden).toBe(false);
        }
      }
    } finally {
      await integrationDb().deleteFrom("core_two_factor").where("id", "=", twoFactor).execute();
      await integrationDb().deleteFrom("core_account").where("id", "=", oidc).execute();
      await integrationDb().updateTable("core_user").set({ twoFactorEnabled: false }).where("id", "=", ana.id).execute();
    }
  });

  it("RF-NUC-134 (permisos y aislamiento): solo un OWNER la pide, la ve y la descarga; y solo quien la pidió; lo demás es 403 o 404", async () => {
    expect((await ask(null)).status).toBe(401);
    expect((await ask(carlos)).status).toBe(403);
    expect((await request("GET", H(casaA, "/exports/current"), carlos)).status).toBe(403);
    expect((await ask(berta)).status).toBe(404);
    const { id } = await exported(ana);
    expect((await download(null, id)).status).toBe(401);
    expect((await download(carlos, id)).status).toBe(403);
    expect((await download(berta, id)).status).toBe(404);
    // Desde SU hogar, con el identificador de otro.
    expect((await download(berta, id, casaB)).status).toBe(404);
    expect((await download(olga, id)).status).toBe(404);
    expect(await current(olga)).toMatchObject({ id, status: "READY", canDownload: false, requestedBy: { displayName: "Ana" } });
    expect(await current(ana)).toMatchObject({ canDownload: true });
    expect(JSON.stringify(await current(ana))).not.toContain("storageKey");

    // Quien deja de ser OWNER deja de poder descargarla.
    await integrationDb().updateTable("core_member").set({ role: "ADMIN" }).where("id", "=", members["Ana"]!).execute();
    try {
      expect((await download(ana, id)).status).toBe(403);
    } finally {
      await integrationDb().updateTable("core_member").set({ role: "OWNER" }).where("id", "=", members["Ana"]!).execute();
    }
  });

  it("RF-NUC-134 (permiso al generarla): si quien la pidió ya no es OWNER, no se genera nada", async () => {
    const id = String((await ask(olga)).json["id"]);
    await integrationDb().updateTable("core_member").set({ role: "MEMBER" }).where("id", "=", members["Olga"]!).execute();
    const before = zips().length;
    try {
      await run();
    } finally {
      await integrationDb().updateTable("core_member").set({ role: "OWNER" }).where("id", "=", members["Olga"]!).execute();
    }
    expect(await rowOf(id)).toMatchObject({ status: "FAILED", error: "NOT_ALLOWED", storageKey: null });
    expect(zips().length).toBe(before);
  });

  it("RF-NUC-134 (una por hogar): dos peticiones a la vez dan una; con otra en curso, 409; la nueva sustituye a la lista y borra su fichero; el límite, 429", async () => {
    const statuses = (await Promise.all([ask(ana), ask(olga), ask(ana)])).map((reply) => reply.status).sort();
    expect(statuses).toEqual([202, 409, 409]);
    expect((await ask(ana)).json).toMatchObject({ code: "EXPORT_IN_PROGRESS" });
    await run();
    const first = String((await current(ana))["id"]);
    expect(zips()).toContain(`${first}.zip`);

    await integrationDb().deleteFrom("core_rate_limit").where("key", "like", "household-export%").execute();
    const second = await exported(olga);
    expect((await rowOf(first)).status).toBe("EXPIRED");
    expect(zips()).not.toContain(`${first}.zip`);
    expect(zips()).toContain(`${second.id}.zip`);

    for (let index = 0; index < 4; index += 1) await exported(ana);
    const limited = await ask(ana);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    // El límite es del hogar: otro sigue pudiendo.
    expect((await ask(berta, casaB)).status).toBe(202);
  });

  it("RF-NUC-134 (aviso): al terminar avisa solo a quien la pidió, y el aviso lleva a los ajustes; queda en la actividad quién la pidió", async () => {
    const { id } = await exported(ana);
    const inbox = async (user: User) => (await request("GET", H(casaA, "/notifications"), user)).json["items"] as Row[];
    expect(await inbox(ana)).toMatchObject([{ type: "core.export.completed", title: "Tu exportación está lista", path: `/h/${casaA}/settings/export` }]);
    expect(await inbox(olga)).toEqual([]);
    const activity = await integrationDb().selectFrom("core_activity").select(["event", "actorMemberId"]).where("householdId", "=", casaA).where("event", "like", "core.export.%").orderBy("createdAt", "desc").execute();
    expect(activity[0]).toEqual({ event: "core.export.requested", actorMemberId: members["Ana"] });
    expect(activity.some((entry) => entry.event === "core.export.completed")).toBe(false);
    expect(id).not.toBe("");
  });

  it("RF-NUC-134 (hogar archivado): se puede exportar y descargar", async () => {
    await integrationDb().updateTable("core_household").set({ status: "ARCHIVED" }).where("id", "=", casaB).execute();
    try {
      expect((await exported(berta, casaB)).json("core.json")["household"]).toMatchObject({ status: "ARCHIVED" });
    } finally {
      await integrationDb().updateTable("core_household").set({ status: "ACTIVE" }).where("id", "=", casaB).execute();
    }
  });

  it("RF-NUC-134 (caducidad): a los 7 días responde 404 aunque no se haya limpiado, y la limpieza borra fichero y deja la fila", async () => {
    const { id } = await exported(ana);
    const row = await rowOf(id);
    expect(row.expiresAt!.getTime() - row.readyAt!.getTime()).toBe(EXPORT_TTL_MS);
    expect((await runCleanup(new Date())).exports).toBe(0);
    expect(zips()).toContain(`${id}.zip`);

    const past = new Date(Date.now() - 8 * 24 * HOUR);
    await integrationDb().updateTable("core_household_export").set({ createdAt: past, readyAt: past, expiresAt: new Date(Date.now() - HOUR) }).where("id", "=", id).execute();
    expect((await download(ana, id)).status).toBe(404);
    expect(await current(ana)).toMatchObject({ status: "EXPIRED", canDownload: false });
    expect((await runCleanup(new Date())).exports).toBe(1);
    expect(zips()).not.toContain(`${id}.zip`);
    expect((await rowOf(id)).status).toBe("EXPIRED");
  });

  it("RF-NUC-134 (lectura coherente): lo que se escribe mientras se genera no entra a medias", async () => {
    const marker = `Escrita durante la exportación ${createId()}`;
    modulesOf((module) =>
      module.id === "lists"
        ? {
            id: module.id,
            exporter: async () => {
              const real = await module.exporter();
              return {
                ...real,
                export: async (scope, sink) => {
                  // Otra conexión confirma una lista después de abrir la instantánea.
                  await list(casaA, marker, "HOUSEHOLD");
                  await real.export(scope, sink);
                },
              };
            },
          }
        : module,
    );
    expect((await exported(ana)).everything).not.toContain(marker);
    modulesOf();
    expect((await exported(ana)).everything).toContain(marker);
  });

  it("RNF-NUC-05 (proveedor que falla): se reintenta; en el último intento el ZIP sale sin ese módulo ni su actividad, y lo dice", async () => {
    modulesOf((module) =>
      module.id === "lists"
        ? { id: module.id, exporter: async () => ({ ...(await module.exporter()), export: async (scope) => void (await scope.db.selectFrom("lists_list").select("noExiste" as "id").execute()) }) }
        : module,
    );
    const id = String((await ask(ana)).json["id"]);
    for (let attempt = 1; attempt < EXPORT_MAX_ATTEMPTS; attempt += 1) {
      await run();
      expect(await rowOf(id)).toMatchObject({ status: "PENDING", attempts: attempt });
    }
    await run();
    expect(await current(ana)).toMatchObject({ status: "READY", missingModules: ["lists"] });
    const entries = readZip((await download(ana, id)).bytes);
    expect(entries.has("lists.json")).toBe(false);
    expect(entries.has("expenses.json")).toBe(true);
    expect(JSON.parse(String(entries.get("manifest.json")))).toMatchObject({ missingModules: ["lists"] });
    expect(String(entries.get("core.json"))).not.toContain("lists.list.created");
    expect((await request("GET", H(casaA, "/notifications"), ana)).json["items"]).toMatchObject([{ body: expect.stringContaining("incompleta") }]);
    expect(zips().filter((name) => !name.endsWith(".zip"))).toEqual([]);
  });

  it("RF-NUC-134 (interrupciones): una parada la devuelve a la espera; un proceso muerto no la bloquea; y un intento perdido no escribe el resultado", async () => {
    const id = String((await ask(ana)).json["id"]);
    // Dos procesos a la vez: solo uno se la lleva.
    expect((await Promise.all([run(), run()])).sort()).toEqual([false, true]);
    expect((await rowOf(id)).attempts).toBe(1);

    const second = String((await ask(ana)).json["id"]);
    const controller = new AbortController();
    modulesOf((module) => ({ id: module.id, exporter: async () => (controller.abort(), module.exporter()) }));
    await run(new Date(), controller.signal);
    expect(await rowOf(second)).toMatchObject({ status: "PENDING", attempts: 1 });

    // Otro proceso se la quitó a mitad (su intento se dio por muerto): el primero no publica nada.
    modulesOf((module) => ({
      id: module.id,
      exporter: async () => {
        await integrationDb().updateTable("core_household_export").set({ attempts: 9 }).where("id", "=", second).execute();
        return module.exporter();
      },
    }));
    await run();
    expect(await rowOf(second)).toMatchObject({ status: "RUNNING", attempts: 9, storageKey: null });
    expect(zips().some((name) => name.startsWith(second))).toBe(false);
    // Aún no se considera abandonada; más tarde sí, y con los intentos agotados falla y deja pedir otra.
    modulesOf();
    expect(await run()).toBe(false);
    expect(await run(new Date(Date.now() + 4 * 60_000))).toBe(true);
    expect(await rowOf(second)).toMatchObject({ status: "FAILED", error: "INTERNAL" });
    expect((await ask(ana)).status).toBe(202);
  });

  it("RF-NUC-134 (ZIP de más de 4 GiB): se descarga con su tamaño de verdad, no con el módulo de 2³²", async () => {
    const { id } = await exported(ana);
    const size = 5 * 2 ** 30 + 123;
    // Disperso: ocupa en disco lo que ocupaba.
    truncateSync(path.join(exportsRoot(), casaA, `${id}.zip`), size);
    const response = await app.request(H(casaA, `/exports/${id}/download`), { headers: { cookie: ana.cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe(String(size));
    const reader = response.body!.getReader();
    expect(Buffer.from((await reader.read()).value!).subarray(0, 2).toString()).toBe("PK");
    await reader.cancel();
  });

  it("RF-NUC-134 (sin fichero): si el ZIP no está en el disco, como tras restaurar una copia, se ve caducada", async () => {
    const { id } = await exported(ana);
    rmSync(path.join(exportsRoot(), casaA, `${id}.zip`));
    expect(await current(ana)).toMatchObject({ status: "EXPIRED", canDownload: false });
    expect((await download(ana, id)).status).toBe(404);
  });

  it("RF-NUC-134 (imagen de perfil): en el hogar personal sale como imagen del miembro, sin el identificador de la cuenta", async () => {
    const personal = await integrationDb().selectFrom("core_household").select("id").where("type", "=", "PERSONAL").where("createdByUserId", "=", ana.id).executeTakeFirstOrThrow();
    const member = await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", personal.id).executeTakeFirstOrThrow();
    const image = await attach(personal.id, "avatar", { module: "core", type: "user", id: ana.id });
    const { json, everything } = await exported(ana, personal.id);
    expect(json("core.json")["attachments"]).toMatchObject([{ id: image, references: [{ moduleId: "core", entityType: "member", entityId: member.id }] }]);
    expect(everything).not.toContain(ana.id);
  });

  it("RF-NUC-134 (sin espacio): falla con su motivo, avisa y no deja restos", async () => {
    class FullDisk extends ExportStorage {
      override async freeBytes() {
        return 0;
      }
    }
    configureExports({ storage: new FullDisk(dataDir), modules: registry.manifests.map(({ descriptor, providers }) => ({ id: descriptor.id, exporter: providers!.export! })), enqueue: async () => null });
    const id = String((await ask(ana)).json["id"]);
    const before = zips();
    await run();
    expect(await current(ana)).toMatchObject({ id, status: "FAILED", failureCode: "NO_SPACE", canDownload: false });
    expect(zips()).toEqual(before);
    expect((await request("GET", H(casaA, "/notifications"), ana)).json["items"]).toMatchObject([{ type: "core.export.failed" }]);
  });

  it("RF-NUC-134 (en segundo plano): la cola real la genera sin que nadie llame al trabajo", async () => {
    await bootstrap(registry, loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_DATA_DIR: dataDir, FOGARR_PUSH: "off", FOGARR_TRUST_PROXY: "true" })).then((next) => {
      deps = next;
      app = createApp(next);
    });
    await deps.jobs.start();
    const id = String((await ask(ana)).json["id"]);
    await expect.poll(async () => (await rowOf(id)).status, { timeout: 20_000, interval: 200 }).toBe("READY");
    expect((await jobStates("core.export.run")).length).toBeGreaterThan(0);
    expect(readFileSync(path.join(exportsRoot(), casaA, `${id}.zip`)).subarray(0, 2).toString()).toBe("PK");
  });
});
