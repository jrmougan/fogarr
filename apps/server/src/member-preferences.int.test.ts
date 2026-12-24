import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAccountHarness, dumpTables, ORIGIN, type Person, type Reply } from "@/core/account/testing";
import { settleLastSeen } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Panel y barra inferior de cada miembro (docs/spec/01-nucleo.md, RF-NUC-65) contra PostgreSQL real.

const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
const NONE = { dashboard: null, bar: null };
const DASHBOARD = { order: ["core.activity", "expenses.balance"], hidden: ["lists.overview"] };
const BAR = ["vehicles", "lists"];
/** Lo que cambia con cualquier petición, escriba o no: último uso de la credencial y contadores. */
const BOOKKEEPING = ["core_api_key", "core_rate_limit", "core_session", "core_user"];

describe.skipIf(!integrationDatabaseAvailable())("preferencias del miembro (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ana: Person;
  let leo: Person;
  const h = createAccountHarness(() => app);

  const put = async (person: Person, householdId: string, body: unknown, memberId?: string): Promise<Reply> =>
    h.as(person).send("PUT", H(householdId, `/members/${memberId ?? (await h.memberId(householdId, person))}/preferences`), body);
  const read = async (person: Person, householdId: string) => (await h.as(person).ok("GET", H(householdId))).json;
  const column = async (householdId: string, person: Person) =>
    (await integrationDb().selectFrom("core_member").select("preferences").where("id", "=", await h.memberId(householdId, person)).executeTakeFirstOrThrow()).preferences;
  async function claim(person: Person, householdId: string): Promise<void> {
    const invite = await h.as(ana).ok("POST", H(householdId, "/invites"), { expiresAt: new Date(Date.now() + 86_400_000).toISOString(), role: "MEMBER" });
    await h.as(person).ok("POST", "/api/v1/invites/claim", { token: invite.json.token });
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_member_preferences");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_REGISTRATION: "open", FOGARR_TRUST_PROXY: "true" }),
    );
    app = createApp(deps);
    ana = await h.createPerson("Ana");
    leo = await h.createPerson("Leo");
  });
  afterAll(async () => {
    await settleLastSeen();
    await deps?.jobs.stop();
    await database?.drop();
  });

  it("RF-NUC-65 (servidor): se guardan, se leen con el hogar, y lo omitido no cambia; `null` vuelve a lo original", async () => {
    const casa = await h.createHousehold(ana, "Casa");
    expect((await read(ana, casa)).preferences).toEqual(NONE);
    const first = await put(ana, casa, { dashboard: DASHBOARD, bar: BAR });
    expect(first.status, first.text).toBe(200);
    expect(first.json).toEqual({ dashboard: DASHBOARD, bar: BAR });
    expect((await read(ana, casa)).preferences).toEqual(first.json);

    expect((await put(ana, casa, { bar: ["pets"] })).json).toEqual({ dashboard: DASHBOARD, bar: ["pets"] });
    const other = { order: ["lists.overview"], hidden: [] };
    expect((await put(ana, casa, { dashboard: other })).json).toEqual({ dashboard: other, bar: ["pets"] });
    expect((await put(ana, casa, {})).json).toEqual({ dashboard: other, bar: ["pets"] });
    expect((await put(ana, casa, { dashboard: null })).json).toEqual({ dashboard: null, bar: ["pets"] });
    expect((await put(ana, casa, { dashboard: other, bar: null })).json).toEqual({ dashboard: other, bar: null });
    expect((await put(ana, casa, { dashboard: null, bar: null })).json).toEqual(NONE);
    expect((await read(ana, casa)).preferences).toEqual(NONE);
  });

  it("RF-NUC-65 (servidor), RF-NUC-04: conviven con «Primeros pasos» en los dos sentidos", async () => {
    const casa = await h.createHousehold(ana, "Pasos");
    const eva = await h.createPerson("Eva");
    await claim(eva, casa);
    await put(eva, casa, { dashboard: DASHBOARD, bar: BAR });
    expect(await read(eva, casa)).toMatchObject({ firstSteps: true, preferences: { dashboard: DASHBOARD, bar: BAR } });
    await h.as(eva).ok("POST", H(casa, "/first-steps/close"), {});
    expect(await read(eva, casa)).toMatchObject({ firstSteps: false, preferences: { dashboard: DASHBOARD, bar: BAR } });
    await put(eva, casa, { dashboard: null, bar: null });
    expect(await read(eva, casa)).toMatchObject({ firstSteps: false, preferences: NONE });
    expect(await column(casa, eva)).toEqual({ firstSteps: "closed" });
  });

  it("RF-NUC-65 (servidor): solo cambian las mías en ese hogar: ni las de los demás ni las de mi miembro de otro", async () => {
    const casa = await h.createHousehold(ana, "Compartida");
    const otra = await h.createHousehold(ana, "Otra");
    await h.join(casa, leo);
    await put(leo, casa, { bar: ["pets"] });
    await put(ana, otra, { bar: ["expenses"] });
    await put(ana, casa, { dashboard: DASHBOARD, bar: BAR });
    expect((await read(leo, casa)).preferences).toEqual({ dashboard: null, bar: ["pets"] });
    expect((await read(ana, otra)).preferences).toEqual({ dashboard: null, bar: ["expenses"] });
  });

  it("RF-NUC-65 (servidor): las de otro miembro, 403 también para el propietario; un miembro inexistente o de otro hogar y un hogar ajeno, 404", async () => {
    const casa = await h.createHousehold(ana, "Permisos");
    const ajena = await h.createHousehold(leo, "Ajena");
    const leoInCasa = await h.join(casa, leo);
    const anaInCasa = await h.memberId(casa, ana);
    const leoInAjena = await h.memberId(ajena, leo);
    expect((await put(ana, casa, { bar: BAR }, leoInCasa)).status).toBe(403);
    expect((await put(leo, casa, { bar: BAR }, anaInCasa)).status).toBe(403);
    expect((await put(ana, casa, { bar: BAR }, "no_existe_este_id")).status).toBe(404);
    expect((await put(ana, casa, { bar: BAR }, leoInAjena)).status).toBe(404);
    // En un hogar ajeno da igual qué miembro se nombre.
    expect((await put(ana, ajena, { bar: BAR }, leoInAjena)).status).toBe(404);
    expect((await put(ana, ajena, { bar: BAR }, anaInCasa)).status).toBe(404);
    expect((await h.call("PUT", H(casa, `/members/${anaInCasa}/preferences`), { bar: BAR })).status).toBe(401);
    for (const [household, person] of [[casa, ana], [casa, leo], [ajena, leo]] as const) expect((await read(person, household)).preferences).toEqual(NONE);
  });

  it("RF-NUC-65 (servidor): con el hogar archivado también se cambian", async () => {
    const casa = await h.createHousehold(ana, "Archivada");
    await h.as(ana).ok("POST", H(casa, "/status"), { status: "ARCHIVED" });
    expect((await put(ana, casa, { bar: BAR })).status).toBe(200);
    expect(await read(ana, casa)).toMatchObject({ status: "ARCHIVED", preferences: { dashboard: null, bar: BAR } });
  });

  it("RF-NUC-65 (servidor), RF-NUC-141: una clave de API de solo lectura recibe 403 y no cambia nada; una normal sí las cambia", async () => {
    const casa = await h.createHousehold(ana, "Claves");
    await put(ana, casa, { dashboard: DASHBOARD });
    const readOnly = (await h.createKey(ana, { readOnly: true })).key;
    const full = (await h.createKey(ana)).key;
    const url = H(casa, `/members/${await h.memberId(casa, ana)}/preferences`);
    const dump = () => dumpTables((table) => !BOOKKEEPING.includes(table));
    const before = await dump();
    const reply = await h.call("PUT", url, { dashboard: null, bar: BAR }, { bearer: readOnly });
    expect(reply.status, reply.text).toBe(403);
    expect(reply.json.code).toBe("API_KEY_READ_ONLY");
    expect(await dump()).toEqual(before);
    expect((await h.call("PUT", url, { bar: BAR }, { bearer: full })).json).toEqual({ dashboard: DASHBOARD, bar: BAR });
  });

  it("RF-NUC-65 (servidor): rechaza ids mal formados y más de tres módulos sin cambiar nada; los repetidos se limpian", async () => {
    const casa = await h.createHousehold(ana, "Validación");
    await put(ana, casa, { bar: ["pets"] });
    const wrong: unknown[] = [
      { dashboard: { order: ["sin-punto"], hidden: [] } },
      { dashboard: { order: [], hidden: ["Pets.today"] } },
      { dashboard: { order: ["pets.<b>"], hidden: [] } },
      { dashboard: { order: [`pets.${"a".repeat(100)}`], hidden: [] } },
      { dashboard: { order: Array.from({ length: 201 }, (_, index) => `pets.w${index}`), hidden: [] } },
      { dashboard: { order: ["pets.today"] } },
      { bar: Array.from({ length: 21 }, (_, index) => `modulo${index}`) },
      { bar: ["../expenses"] },
      { bar: [] },
      { bar: "expenses" },
    ];
    for (const body of wrong) expect((await put(ana, casa, body)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    expect((await read(ana, casa)).preferences).toEqual({ dashboard: null, bar: ["pets"] });
    const repeated = await put(ana, casa, { dashboard: { order: ["pets.today", "core.activity", "pets.today"], hidden: ["core.activity", "core.activity"] }, bar: ["lists", "lists", "pets"] });
    expect(repeated.json).toEqual({ dashboard: { order: ["pets.today", "core.activity"], hidden: ["core.activity"] }, bar: ["lists", "pets"] });
  });

  it("RF-NUC-65 (servidor): quien sale y vuelve al hogar las conserva", async () => {
    const casa = await h.createHousehold(ana, "Vuelta");
    const noa = await h.createPerson("Noa");
    await claim(noa, casa);
    await put(noa, casa, { dashboard: DASHBOARD, bar: BAR });
    await h.as(noa).ok("DELETE", H(casa, `/members/${await h.memberId(casa, noa)}`), {});
    expect((await h.as(noa).get(H(casa))).status).toBe(404);
    await claim(noa, casa);
    expect((await read(noa, casa)).preferences).toEqual({ dashboard: DASHBOARD, bar: BAR });
  });

  it("RF-NUC-65 (servidor): es personal: no deja actividad ni eventos", async () => {
    const casa = await h.createHousehold(ana, "Callada");
    const traces = () => dumpTables((table) => ["core_activity", "core_event_outbox", "core_notification"].includes(table));
    const before = await traces();
    expect((await put(ana, casa, { dashboard: DASHBOARD, bar: BAR })).status).toBe(200);
    expect(await traces()).toEqual(before);
  });
});
