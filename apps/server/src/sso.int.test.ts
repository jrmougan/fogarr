import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { createSsoProvisioner } from "@/core/users";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// SSO por OIDC de extremo a extremo (RF-NUC-16) contra PostgreSQL REAL y un proveedor FALSO que
// escucha en 127.0.0.1, firma de verdad y, cuando la prueba lo pide, miente. Ninguna prueba
// llama a un proveedor real.
//
// El orden importa: primero la instalación vacía, después el asistente y el resto.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const ADMIN = { name: "Ana", email: "ana@fogarr.test" };

type Json = Record<string, unknown>;
interface Behavior {
  discovery?: (document: Json) => Json;
  discoveryStatus?: number;
  discoveryDelayMs?: number;
  claims?: (claims: Json) => Json;
  foreignKey?: boolean;
  idToken?: (token: string) => string | undefined;
  tokenStatus?: number;
  userinfo?: (claims: Json) => Json;
  userinfoStatus?: number;
}
interface FakeProvider {
  behavior: Behavior;
  hits: Record<string, number>;
  setIdentity(identity: Json): void;
  listen(port?: number): Promise<string>;
  close(): Promise<void>;
}

/** El proveedor falso vive con las pruebas de la web: se carga por su ruta, sin importarlo. */
async function fakeProvider(): Promise<FakeProvider> {
  const url = new URL("../../web/e2e/support/fake-oidc-server.mjs", import.meta.url).href;
  const module = (await import(/* @vite-ignore */ url)) as { createFakeOidcServer(): FakeProvider };
  return module.createFakeOidcServer();
}

describe.skipIf(!integrationDatabaseAvailable())("SSO por OIDC (PostgreSQL)", () => {
  type App = ReturnType<typeof createApp>;
  let database: FreshDatabase;
  let provider: FakeProvider;
  let issuer = "";
  const running: Bootstrapped[] = [];
  /** SSO configurado, sin alta automática; y los demás, según el registro. */
  let app: App;
  let plain: App;
  let autoOpen: App;
  let autoInvite: App;
  let autoClosed: App;
  let ipCounter = 0;
  /** Una IP distinta por llamada, para que una prueba no gaste el cupo de otra. */
  const freshIp = () => `198.51.${100 + Math.floor((ipCounter += 1) / 250)}.${(ipCounter % 250) + 1}`;

  async function start(extra: Record<string, string> = {}): Promise<App> {
    const deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        ...extra,
      }),
    );
    running.push(deps);
    return createApp(deps);
  }
  const oidc = (extra: Record<string, string> = {}) => ({
    FOGARR_OIDC_ISSUER: issuer,
    FOGARR_OIDC_CLIENT_ID: "fogarr-e2e",
    FOGARR_OIDC_CLIENT_SECRET: "e2e-oidc-secret",
    ...extra,
  });

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_sso");
    provider = await fakeProvider();
    issuer = await provider.listen();
    plain = await start();
    app = await start(oidc({ FOGARR_REGISTRATION: "open" }));
    autoOpen = await start(oidc({ FOGARR_OIDC_AUTO_REGISTER: "true", FOGARR_REGISTRATION: "open" }));
    autoInvite = await start(oidc({ FOGARR_OIDC_AUTO_REGISTER: "true", FOGARR_REGISTRATION: "invite" }));
    autoClosed = await start(oidc({ FOGARR_OIDC_AUTO_REGISTER: "true", FOGARR_REGISTRATION: "closed" }));
  });

  afterAll(async () => {
    for (const deps of running) await deps.jobs.stop();
    await provider?.close();
    await database?.drop();
  });

  beforeEach(() => {
    for (const name of Object.keys(provider.behavior)) delete provider.behavior[name as keyof Behavior];
  });

  // ------------------------------------------------------------------ Utilidades

  interface CallOptions {
    cookie?: string;
    ip?: string;
    server?: App;
  }
  async function call(method: string, path: string, body?: unknown, options: CallOptions = {}) {
    const headers: Record<string, string> = { "x-forwarded-for": options.ip ?? freshIp(), origin: ORIGIN };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    const response = await (options.server ?? app).request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: Json | null = null;
    try {
      json = text ? (JSON.parse(text) as Json) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, location: response.headers.get("location"), setCookies: response.headers.getSetCookie() };
  }
  const cookieHeader = (setCookies: readonly string[]) => setCookies.map((cookie) => cookie.split(";")[0]).join("; ");
  const sessionOf = (setCookies: readonly string[]) => {
    const cookie = setCookies.find((value) => value.startsWith(`${SESSION}=`) && !value.startsWith(`${SESSION}=;`));
    return cookie ? cookieHeader([cookie]) : null;
  };
  const signIn = (email: string, options: CallOptions = {}) => call("POST", "/api/auth/sign-in/email", { email, password: PASSWORD }, options);

  /** Empieza el flujo: a dónde manda el navegador y qué cookies le deja. */
  async function begin(options: CallOptions & { link?: boolean; body?: Json } = {}) {
    const started = await call("POST", options.link ? "/api/auth/link-social" : "/api/auth/sign-in/social", options.body ?? {}, options);
    expect(started.status, started.text).toBe(200);
    const cookie = [options.cookie, cookieHeader(started.setCookies)].filter(Boolean).join("; ");
    return { url: String(started.json?.["url"]), cookie };
  }
  /** Visita al proveedor: la dirección de vuelta, relativa a fogarr. */
  async function visit(url: string): Promise<string> {
    const response = await fetch(url, { redirect: "manual" });
    expect(response.status).toBe(302);
    const back = new URL(response.headers.get("location") ?? "");
    expect(back.origin + back.pathname).toBe(`${ORIGIN}/api/auth/callback/oidc`);
    return back.pathname + back.search;
  }
  /** Flujo completo con una identidad del proveedor. */
  async function sso(identity: Json, options: CallOptions & { link?: boolean; body?: Json } = {}) {
    provider.setIdentity(identity);
    const { url, cookie } = await begin(options);
    const result = await call("GET", await visit(url), undefined, { ...options, cookie });
    expect(result.status).toBe(302);
    return { ...result, session: sessionOf(result.setCookies), error: new URL(result.location ?? "").searchParams.get("ssoError") };
  }
  const identityOf = (sub: string, email: string, extra: Json = {}): Json => ({ sub, email, email_verified: true, name: "Nombre SSO", ...extra });

  const db = () => integrationDb();
  const ssoAccounts = () => db().selectFrom("core_account").selectAll().where("providerId", "=", "oidc").execute();
  const userByEmail = (email: string) => db().selectFrom("core_user").selectAll().where("email", "=", email).executeTakeFirst();
  const eventsOf = async (userId: string) => (await db().selectFrom("core_security_event").select("kind").where("userId", "=", userId).orderBy("createdAt").execute()).map((event) => event.kind);
  const counts = async () => ({
    users: (await db().selectFrom("core_user").select("id").execute()).length,
    accounts: (await db().selectFrom("core_account").select("id").execute()).length,
    sessions: (await db().selectFrom("core_session").select("id").execute()).length,
  });

  /** Usuario con contraseña, copiada de la de la administradora. */
  async function insertUser(email: string): Promise<string> {
    const id = createId();
    const { password } = await db().selectFrom("core_account").select("password").where("providerId", "=", "credential").executeTakeFirstOrThrow();
    await db().insertInto("core_user").values({ id, name: "Otra", email }).execute();
    await db().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password }).execute();
    return id;
  }
  async function openSession(email: string): Promise<string> {
    const session = sessionOf((await signIn(email)).setCookies);
    if (!session) throw new Error("no se ha podido iniciar sesión");
    return session;
  }
  /** Usuario nuevo, con sesión y ya vinculado a `sub`. */
  async function linkedUser(email: string, sub: string) {
    const id = await insertUser(email);
    const cookie = await openSession(email);
    const linked = await sso(identityOf(sub, email), { link: true, cookie });
    expect(linked.location).toBe(`${ORIGIN}/account/security`);
    return { id, cookie };
  }

  // ------------------------------------------------------------------ Instalación vacía

  it("RF-NUC-16 (alta automática): antes del asistente no crea nada, aunque el registro esté abierto", async () => {
    const result = await sso(identityOf("primero", "primero@fogarr.test"), { server: autoOpen });
    expect(result).toMatchObject({ error: "not_allowed", session: null });
    expect(await counts()).toEqual({ users: 0, accounts: 0, sessions: 0 });
    const setup = await call("POST", "/api/v1/setup", { ...ADMIN, password: PASSWORD, household: { name: "Casa", timezone: "Europe/Madrid", currency: "EUR", locale: "es" } });
    expect(setup.status).toBe(201);
  });

  // ------------------------------------------------------------------ Disponibilidad

  it("RF-NUC-16 (sin configurar): las rutas responden 404 y meta dice que no hay SSO", async () => {
    for (const [method, path] of [["POST", "/api/auth/sign-in/social"], ["POST", "/api/auth/link-social"], ["GET", "/api/auth/callback/oidc?code=a&state=b"]] as const) {
      expect((await call(method, path, method === "POST" ? {} : undefined, { server: plain })).status, path).toBe(404);
    }
    expect((await call("GET", "/api/v1/meta", undefined, { server: plain })).json).toMatchObject({ features: { oidc: false } });
    expect((await call("GET", "/api/v1/meta")).json).toMatchObject({ features: { oidc: true } });
  });

  it("RF-NUC-16 (configurado): solo se abren esas rutas, y otra de Better Auth sigue en 404", async () => {
    for (const path of ["/api/auth/unlink-account", "/api/auth/get-access-token", "/api/auth/refresh-token", "/api/auth/callback/oidc", "/api/auth/callback/google"]) {
      expect((await call("POST", path, {})).status, path).toBe(404);
    }
    expect((await call("GET", "/api/auth/callback/google?code=a")).status).toBe(404);
  });

  it("RF-NUC-16 (proveedor caído o lento): 503, la vuelta acaba en /login y la contraseña sigue funcionando", { timeout: 30_000 }, async () => {
    provider.behavior.discoveryStatus = 500;
    const down = await start(oidc());
    const started = await call("POST", "/api/auth/sign-in/social", {}, { server: down });
    expect(started.status).toBe(503);
    expect(started.json).toMatchObject({ code: "SSO_UNAVAILABLE" });
    expect((await call("GET", "/api/auth/callback/oidc?code=a&state=b", undefined, { server: down })).location).toBe(`${ORIGIN}/login?ssoError=unavailable`);
    expect((await signIn(ADMIN.email, { server: down })).status).toBe(200);

    delete provider.behavior.discoveryStatus;
    provider.behavior.discoveryDelayMs = 20_000;
    const slow = await start(oidc());
    let finished = false;
    const pending = call("POST", "/api/auth/sign-in/social", {}, { server: slow }).finally(() => (finished = true));
    expect((await signIn(ADMIN.email, { server: slow })).status).toBe(200);
    expect(finished).toBe(false);
    expect((await pending).status).toBe(503);
  });

  it("RF-NUC-16 (descubrimiento): un emisor que no es exactamente el configurado, o sin claves asimétricas, es 503", async () => {
    const lies: Array<(document: Json) => Json> = [
      (document) => ({ ...document, issuer: "https://otro.test" }),
      (document) => ({ ...document, issuer: `${String(document["issuer"])}/` }),
      (document) => ({ ...document, id_token_signing_alg_values_supported: ["none", "HS256"] }),
      ({ jwks_uri: _jwks, ...document }) => document,
    ];
    for (const discovery of lies) {
      provider.behavior.discovery = discovery;
      expect((await call("POST", "/api/auth/sign-in/social", {}, { server: await start(oidc()) })).status).toBe(503);
    }
  });

  it("RF-NUC-16 (descubrimiento): si el documento cambia entre la comprobación y el montaje, tampoco vale", async () => {
    let requests = 0;
    provider.behavior.discovery = (document) => ((requests += 1) === 1 ? document : { ...document, issuer: "https://otro.test" });
    expect((await call("POST", "/api/auth/sign-in/social", {}, { server: await start(oidc()) })).status).toBe(503);
    expect(requests).toBe(2);
  });

  // ------------------------------------------------------------------ Petición al proveedor

  it("RF-NUC-16 (petición): lleva PKCE S256, nonce, state y los ámbitos justos", async () => {
    const { url } = await begin();
    const query = new URL(url).searchParams;
    expect(Object.fromEntries(query)).toMatchObject({
      response_type: "code",
      client_id: "fogarr-e2e",
      redirect_uri: `${ORIGIN}/api/auth/callback/oidc`,
      code_challenge_method: "S256",
    });
    expect(query.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"]);
    for (const name of ["state", "nonce", "code_challenge"]) expect(query.get(name)?.length, name).toBeGreaterThanOrEqual(32);
  });

  it("RF-NUC-16 (cuerpo): callbackURL externa, idToken, ámbitos, parámetros y requestSignUp se ignoran", async () => {
    const before = await counts();
    const body = {
      callbackURL: "https://malo.test/",
      errorCallbackURL: "https://malo.test/",
      newUserCallbackURL: "https://malo.test/",
      idToken: { token: "e30.e30.x" },
      scopes: ["admin"],
      additionalParams: { prompt: "none" },
      loginHint: "ana@fogarr.test",
      requestSignUp: true,
    };
    const { url } = await begin({ body });
    expect(url).not.toMatch(/malo|admin|prompt|login_hint/);
    const result = await sso(identityOf("intruso", "intruso@fogarr.test"), { body });
    expect(result.error).toBe("not_allowed");
    expect(result.location?.startsWith(`${ORIGIN}/login`)).toBe(true);
    expect(await counts()).toEqual(before);
  });

  // ------------------------------------------------------------------ State

  it("RF-NUC-16 (state): ausente, inventado, de otro navegador o reutilizado no abre sesión", async () => {
    const { cookie: own } = await linkedUser("state@fogarr.test", "state");
    provider.setIdentity(identityOf("state", "state@fogarr.test"));
    const rejected = async (path: string, cookie?: string) => {
      const result = await call("GET", path, undefined, cookie ? { cookie } : {});
      expect(result.status).toBe(302);
      expect(sessionOf(result.setCookies)).toBeNull();
      expect(new URL(result.location ?? "").searchParams.get("ssoError"), path.split("?")[0]).toBe("expired");
    };
    expect(own).toBeTruthy();

    const first = await begin();
    const back = new URL(await visit(first.url), ORIGIN);
    const without = new URL(back);
    without.searchParams.delete("state");
    await rejected(without.pathname + without.search, first.cookie);
    const invented = new URL(back);
    invented.searchParams.set("state", "x".repeat(32));
    await rejected(invented.pathname + invented.search, first.cookie);
    // Sin la cookie del navegador que empezó (CSRF de inicio de sesión), o con la de otro.
    await rejected(back.pathname + back.search);
    await rejected(back.pathname + back.search, (await begin()).cookie);

    const good = await call("GET", back.pathname + back.search, undefined, { cookie: first.cookie });
    expect(sessionOf(good.setCookies)).not.toBeNull();
    await rejected(back.pathname + back.search, first.cookie);
  });

  // ------------------------------------------------------------------ ID token

  it("RF-NUC-16 (ID token): emisor, audiencia, azp, nonce, caducidad, firma y ausencia se rechazan", async () => {
    const { id } = await linkedUser("token@fogarr.test", "token");
    const before = await counts();
    const past = Math.floor(Date.now() / 1000) - 3600;
    const lies: Record<string, Behavior> = {
      emisor: { claims: (claims) => ({ ...claims, iss: "https://otro.test" }) },
      audiencia: { claims: (claims) => ({ ...claims, aud: "otro-cliente" }) },
      "varias audiencias sin azp": { claims: (claims) => ({ ...claims, aud: ["fogarr-e2e", "otro-cliente"] }) },
      "azp ajeno": { claims: (claims) => ({ ...claims, azp: "otro-cliente" }) },
      "nonce cambiado": { claims: (claims) => ({ ...claims, nonce: "otro" }) },
      "sin nonce": { claims: ({ nonce: _nonce, ...claims }) => claims },
      caducado: { claims: (claims) => ({ ...claims, iat: past - 60, exp: past }) },
      "clave ajena": { foreignKey: true },
      "sin ID token": { idToken: () => undefined },
      "ID token opaco": { idToken: () => "opaco" },
      "alg none": { idToken: (token) => `${Buffer.from('{"alg":"none"}').toString("base64url")}.${token.split(".")[1]}.` },
      "canje fallido": { tokenStatus: 500 },
    };
    for (const [name, behavior] of Object.entries(lies)) {
      Object.assign(provider.behavior, { claims: undefined, foreignKey: undefined, idToken: undefined, tokenStatus: undefined }, behavior);
      const result = await sso(identityOf("token", "token@fogarr.test"));
      expect(result, name).toMatchObject({ session: null, error: "failed" });
    }
    expect(await counts()).toEqual(before);
    expect(await eventsOf(id)).toEqual(["sso.linked"]);
  });

  it("RF-NUC-16 (userinfo): completa el correo que falta en el ID token, salvo que hable de otra persona", async () => {
    await linkedUser("info@fogarr.test", "info");
    const withoutProfile = ({ email: _email, email_verified: _verified, name: _name, ...claims }: Json) => claims;
    provider.behavior.claims = withoutProfile;
    const id = await insertUser("info2@fogarr.test");
    const cookie = await openSession("info2@fogarr.test");
    expect((await sso(identityOf("info2", "info2@fogarr.test"), { link: true, cookie })).error).toBeNull();
    expect((await ssoAccounts()).some((account) => account.userId === id)).toBe(true);

    provider.behavior.userinfo = (claims) => ({ ...claims, sub: "otra" });
    expect(await sso(identityOf("info", "info@fogarr.test"))).toMatchObject({ session: null, error: "failed" });
    // Caído: quien ya está vinculado entra por su `sub`.
    delete provider.behavior.userinfo;
    provider.behavior.userinfoStatus = 500;
    expect((await sso(identityOf("info", "info@fogarr.test"))).session).not.toBeNull();
  });

  // ------------------------------------------------------------------ Sin vincular

  it("RF-NUC-16 (cuenta existente): con el mismo correo verificado NO se vincula sola ni abre sesión", async () => {
    await insertUser("existente@fogarr.test");
    const before = await counts();
    for (const server of [app, autoOpen]) {
      const result = await sso(identityOf("existente", "Existente@fogarr.test"), { server, body: { callbackURL: "/h/abc?x=1" } });
      expect(result).toMatchObject({ session: null, error: "not_linked" });
      const back = new URL(result.location ?? "");
      expect([back.origin, back.pathname, back.searchParams.get("redirect")]).toEqual([ORIGIN, "/login", "/h/abc?x=1"]);
    }
    expect(await counts()).toEqual(before);
    expect((await userByEmail("existente@fogarr.test"))?.emailVerified).toBe(false);
  });

  it("RF-NUC-16 (correo sin verificar): se rechaza igual exista o no una cuenta con ese correo", async () => {
    const before = await counts();
    const answers = [];
    for (const [sub, email] of [["sin-1", ADMIN.email], ["sin-2", "nadie@fogarr.test"]] as const) {
      for (const server of [app, autoOpen]) {
        for (const verified of [false, undefined]) answers.push((await sso(identityOf(sub, email, { email_verified: verified }), { server })).location);
      }
    }
    expect(new Set(answers)).toEqual(new Set([`${ORIGIN}/login?ssoError=email_unverified`]));
    expect(await counts()).toEqual(before);
  });

  it("RF-NUC-16 (sin cuenta): sin alta automática se rechaza con un motivo claro y no se crea nada", async () => {
    const before = await counts();
    expect((await sso(identityOf("nuevo", "nuevo@fogarr.test"))).location).toBe(`${ORIGIN}/login?ssoError=not_allowed`);
    expect(await counts()).toEqual(before);
  });

  it("RF-NUC-16 (alta automática), RF-NUC-84: la cuenta nacida por SSO usa los recordatorios de su hogar personal, y no ve los de otro", async () => {
    const { session } = await sso(identityOf("recuerda", "recuerda@fogarr.test"), { server: autoOpen });
    const cookie = session as string;
    const own = (await userByEmail("recuerda@fogarr.test"))?.id as string;
    const member = await db().selectFrom("core_member").select(["id", "householdId"]).where("userId", "=", own).executeTakeFirstOrThrow();
    const created = await call("POST", `/api/v1/households/${member.householdId}/reminders`, { title: "Regar", dueDate: "2027-01-10" }, { cookie });
    expect(created.status, created.text).toBe(201);
    const done = await call("POST", `/api/v1/households/${member.householdId}/reminders/${String(created.json?.["id"])}/complete`, {}, { cookie });
    expect(done.status, done.text).toBe(200);
    const foreign = await db().selectFrom("core_household").select("id").where("id", "!=", member.householdId).executeTakeFirstOrThrow();
    expect((await call("GET", `/api/v1/households/${foreign.id}/reminders`, undefined, { cookie })).status).toBe(404);
  });

  it("RF-NUC-16 (cancelar): vuelve a /login sin reenviar el texto del proveedor", async () => {
    provider.setIdentity({ error: "access_denied" });
    const { url, cookie } = await begin();
    const result = await call("GET", await visit(url), undefined, { cookie });
    expect(result.location).toBe(`${ORIGIN}/login?ssoError=cancelled`);
    expect(sessionOf(result.setCookies)).toBeNull();
  });

  // ------------------------------------------------------------------ Vincular

  it("RF-NUC-16 (vincular): con sesión se vincula y después se entra; sin guardar ningún token", async () => {
    const { id } = await linkedUser("vincular@fogarr.test", "vincular");
    const account = (await ssoAccounts()).find((row) => row.userId === id);
    expect(account).toMatchObject({
      accountId: `${issuer}#vincular`,
      password: null,
      accessToken: null,
      refreshToken: null,
      idToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
    });
    expect(await eventsOf(id)).toEqual(["sso.linked"]);

    const entered = await sso(identityOf("vincular", "vincular@fogarr.test", { name: "Otro nombre" }), { body: { callbackURL: "/h/abc" } });
    expect(entered.location).toBe(`${ORIGIN}/h/abc`);
    const me = await call("GET", "/api/v1/me", undefined, { cookie: entered.session ?? "" });
    expect(me.json).toMatchObject({ id, email: "vincular@fogarr.test", name: "Otra" });
    // Volver a entrar o a vincular tampoco los guarda.
    const again = await sso(identityOf("vincular", "vincular@fogarr.test"), { link: true, cookie: entered.session ?? "" });
    expect(again.error).toBeNull();
    const rows = (await ssoAccounts()).filter((row) => row.userId === id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ accessToken: null, refreshToken: null, idToken: null });
  });

  it("RF-NUC-16 (vincular): la cuenta se reconoce por su sub, no por el correo, que no cambia", async () => {
    const { id } = await linkedUser("cambio@fogarr.test", "cambio");
    for (const identity of [identityOf("cambio", "nuevo-correo@fogarr.test"), identityOf("cambio", ADMIN.email), identityOf("cambio", "x@fogarr.test", { email_verified: false }), { sub: "cambio" }]) {
      const entered = await sso(identity);
      expect((await call("GET", "/api/v1/me", undefined, { cookie: entered.session ?? "" })).json).toMatchObject({ id });
    }
    expect(await userByEmail("cambio@fogarr.test")).toMatchObject({ id, emailVerified: false });
  });

  it("RF-NUC-16 (vincular): exige sesión, y el mismo correo, verificado", async () => {
    expect((await call("POST", "/api/auth/link-social", {})).status).toBe(401);
    const id = await insertUser("estricta@fogarr.test");
    const cookie = await openSession("estricta@fogarr.test");
    const cases = [
      [identityOf("estricta", "otra@fogarr.test"), "email_mismatch"],
      [identityOf("estricta", "estricta@fogarr.test", { email_verified: false }), "email_unverified"],
      [{ sub: "estricta" }, "email_unverified"],
    ] as const;
    for (const [identity, reason] of cases) {
      const result = await sso(identity, { link: true, cookie });
      expect(result.location).toBe(`${ORIGIN}/account/security?ssoError=${reason}`);
    }
    expect((await ssoAccounts()).filter((row) => row.userId === id)).toEqual([]);
  });

  it("RF-NUC-16 (vincular): vincular con alta automática no crea otra cuenta", async () => {
    const before = await counts();
    const cookie = await openSession(ADMIN.email);
    const result = await sso(identityOf("ajena", "ajena@fogarr.test"), { link: true, cookie, server: autoOpen });
    expect(result.error).toBe("email_mismatch");
    expect((await counts()).users).toBe(before.users);
  });

  it("RF-NUC-16 (vincular): si la sesión se cierra por el camino, no se vincula", async () => {
    const id = await insertUser("cerrada@fogarr.test");
    const cookie = await openSession("cerrada@fogarr.test");
    provider.setIdentity(identityOf("cerrada", "cerrada@fogarr.test"));
    const flow = await begin({ link: true, cookie });
    await db().deleteFrom("core_session").where("userId", "=", id).execute();
    const result = await call("GET", await visit(flow.url), undefined, { cookie: flow.cookie });
    expect(new URL(result.location ?? "").searchParams.get("ssoError")).not.toBeNull();
    expect((await ssoAccounts()).filter((row) => row.userId === id)).toEqual([]);
  });

  it("RF-NUC-16 (vincular): una identidad ya vinculada no pasa a otra cuenta", async () => {
    const first = await linkedUser("una@fogarr.test", "compartido");
    const second = await insertUser("dos@fogarr.test");
    const cookie = await openSession("dos@fogarr.test");
    const result = await sso(identityOf("compartido", "dos@fogarr.test"), { link: true, cookie });
    expect(result.error).toBe("already_linked");
    const rows = (await ssoAccounts()).filter((row) => row.accountId.endsWith("#compartido"));
    expect(rows.map((row) => row.userId)).toEqual([first.id]);
    expect(await eventsOf(second)).toEqual([]);
  });

  // ------------------------------------------------------------------ Alta automática

  it("RF-NUC-10 (alta por SSO): con el registro por invitación o cerrado no se crea ninguna cuenta", async () => {
    const before = await counts();
    for (const server of [autoInvite, autoClosed]) {
      expect((await sso(identityOf("cerrado", "cerrado@fogarr.test"), { server })).error).toBe("not_allowed");
    }
    expect(await counts()).toEqual(before);
  });

  it("RF-NUC-16 (alta automática): con el registro abierto nace con su hogar PERSONAL, sin contraseña ni administración", async () => {
    const result = await sso(identityOf("alta", "Alta@Fogarr.test", { name: `  Alta\n${"a".repeat(80)}` }), { server: autoOpen, body: { callbackURL: "/h/abc" } });
    expect(result.location).toBe(`${ORIGIN}/h/abc`);
    const user = await userByEmail("alta@fogarr.test");
    expect(user).toMatchObject({ emailVerified: true, isInstanceAdmin: false });
    expect(user?.name).toHaveLength(60);
    const accounts = await db().selectFrom("core_account").selectAll().where("userId", "=", user?.id ?? "").execute();
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ providerId: "oidc", accountId: `${issuer}#alta`, password: null, accessToken: null, refreshToken: null, idToken: null });
    const me = await call("GET", "/api/v1/me", undefined, { cookie: result.session ?? "" });
    expect(me.json?.["households"]).toMatchObject([{ type: "PERSONAL", role: "OWNER", name: "Personal" }]);

    // RF-LIS-06 CA3: ese hogar nace con su lista «Compra», como en el registro.
    const lists = await integrationDb()
      .selectFrom("lists_list as l")
      .innerJoin("core_household as h", "h.id", "l.householdId")
      .select(["l.name", "l.type", "l.visibility"])
      .where("h.createdByUserId", "=", String(user?.id))
      .execute();
    expect(lists).toEqual([{ name: "Compra", type: "SHOPPING", visibility: "HOUSEHOLD" }]);

    // La segunda vez entra en la misma cuenta, también donde no hay alta automática.
    const again = await sso(identityOf("alta", "alta@fogarr.test"));
    expect((await call("GET", "/api/v1/me", undefined, { cookie: again.session ?? "" })).json).toMatchObject({ id: user?.id });
    // Sin contraseña: no entra con ninguna, ni puede quedarse sin forma de entrar.
    expect((await signIn("alta@fogarr.test")).status).toBe(401);
    const unlink = await call("POST", "/api/v1/me/sso/unlink", { password: PASSWORD }, { cookie: again.session ?? "" });
    expect([unlink.status, unlink.json?.["code"]]).toEqual([409, "PASSWORD_NOT_SET"]);
    expect((await ssoAccounts()).filter((row) => row.userId === user?.id)).toHaveLength(1);
  });

  it("RF-NUC-16 (alta automática): dos entradas simultáneas crean una sola cuenta, y las dos la reciben", async () => {
    const provision = createSsoProvisioner({
      descriptors: registry.descriptors,
      disabledModules: [],
      lifecycle: (moduleId) => registry.get(moduleId)?.lifecycle,
      personalHouseholdName: "Personal",
      defaults: { timezone: "Europe/Madrid", currency: "EUR", locale: "es" },
      now: () => new Date(),
    });
    const identity = { accountId: `${issuer}#carrera`, email: "carrera@fogarr.test", emailVerified: true, name: "Carrera" };
    const results = await Promise.all(Array.from({ length: 5 }, () => provision(identity, { autoRegister: true })));
    expect(results).toEqual(Array.from({ length: 5 }, () => ({ email: "carrera@fogarr.test" })));
    expect((await ssoAccounts()).filter((row) => row.accountId === identity.accountId)).toHaveLength(1);
    expect(await provision(identity, { autoRegister: false })).toEqual({ email: "carrera@fogarr.test" });
  });

  // ------------------------------------------------------------------ Desvincular

  it("RF-NUC-16 (desvincular): exige sesión web y la contraseña; después el SSO ya no entra", async () => {
    const { id, cookie } = await linkedUser("quitar@fogarr.test", "quitar");
    const unlink = (password: string, options: CallOptions = { cookie }) => call("POST", "/api/v1/me/sso/unlink", { password }, options);
    expect((await unlink(PASSWORD, {})).status).toBe(401);
    const wrong = await unlink("no-es-la-contraseña");
    expect([wrong.status, wrong.json?.["code"]]).toEqual([403, "PASSWORD_INCORRECT"]);
    const done = await unlink(PASSWORD);
    expect([done.status, done.json]).toEqual([200, { unlinked: true }]);
    expect((await ssoAccounts()).filter((row) => row.userId === id)).toEqual([]);
    expect(await eventsOf(id)).toEqual(["sso.linked", "sso.unlinked"]);
    const again = await unlink(PASSWORD);
    expect([again.status, again.json?.["code"]]).toEqual([409, "SSO_NOT_LINKED"]);
    expect((await sso(identityOf("quitar", "quitar@fogarr.test"))).error).toBe("not_linked");
    expect((await signIn("quitar@fogarr.test")).status).toBe(200);
  });

  it("RF-NUC-16 (desvincular): probar contraseñas tiene tope por usuario", async () => {
    await insertUser("tope@fogarr.test");
    const cookie = await openSession("tope@fogarr.test");
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) statuses.push((await call("POST", "/api/v1/me/sso/unlink", { password: "mala" }, { cookie })).status);
    expect(statuses).toEqual([...Array.from({ length: 10 }, () => 403), 429]);
  });

  it("RF-NUC-16 (vuelta): pasarse de intentos acaba en /login, no en un JSON", async () => {
    const ip = freshIp();
    let last = "";
    for (let attempt = 0; attempt <= 20; attempt += 1) last = (await call("GET", "/api/auth/callback/oidc?code=a&state=b", undefined, { ip })).location ?? "";
    expect(last).toBe(`${ORIGIN}/login?ssoError=rate_limited`);
  });

  // ------------------------------------------------------------------ Administrar sin contraseña

  it("RF-NUC-16, RF-NUC-18 (confirmar sin contraseña): quien administra y solo entra por SSO confirma volviendo a entrar; a quien tiene contraseña, entrar por SSO no le vale", async () => {
    const { id } = await linkedUser("solo-sso@fogarr.test", "solo-sso");
    const target = await insertUser("destino@fogarr.test");
    await db().updateTable("core_user").set({ isInstanceAdmin: true }).where("id", "=", id).execute();
    const enter = async () => (await sso(identityOf("solo-sso", "solo-sso@fogarr.test"))).session ?? "";
    const link = (cookie: string) => call("POST", `/api/v1/admin/users/${target}/reset-link`, undefined, { cookie });
    const rejected = async (cookie: string, method: string) => expect((await link(cookie)).json).toMatchObject({ code: "CONFIRMATION_REQUIRED", data: { method } });

    await rejected(await enter(), "password");
    await db().deleteFrom("core_account").where("userId", "=", id).where("providerId", "=", "credential").execute();
    const cookie = await enter();
    expect((await link(cookie)).status).toBe(201);
    // Pasados los 10 minutos, ninguna contraseña le sirve: solo volver a entrar.
    await db().updateTable("core_session").set({ adminConfirmedAt: new Date(Date.now() - 10 * 60_000) }).where("userId", "=", id).execute();
    await rejected(cookie, "signIn");
    const confirmed = await call("POST", "/api/v1/admin/confirmation", { password: PASSWORD }, { cookie });
    expect([confirmed.status, confirmed.json?.["code"]]).toEqual([403, "CONFIRMATION_REQUIRED"]);
    expect((await link(await enter())).status).toBe(201);
    await rejected(cookie, "signIn");
    // Como lo hace la web: pide la dirección del proveedor, cierra la sesión de ahora y se va. La vuelta sigue valiendo.
    const again = await begin({ cookie });
    const out = await call("POST", "/api/auth/sign-out", {}, { cookie });
    expect(out.status).toBe(200);
    const removed = out.setCookies.map((value) => value.split("=")[0]);
    const kept = again.cookie.split("; ").filter((part) => !removed.includes(part.split("=")[0])).join("; ");
    const back = await call("GET", await visit(again.url), undefined, { cookie: kept });
    expect((await link(sessionOf(back.setCookies) ?? "")).status).toBe(201);
    expect((await link(cookie)).status).toBe(404);
    // RF-NUC-18 (último administrador): con el SSO configurado, su vínculo es una forma de entrar; uno de otro emisor, no.
    const others = await db().selectFrom("core_user").select("id").where("isInstanceAdmin", "=", true).where("id", "!=", id).execute();
    await db().updateTable("core_user").set({ isInstanceAdmin: false }).where("id", "in", others.map((row) => row.id)).execute();
    await db().updateTable("core_user").set({ isInstanceAdmin: true }).where("id", "=", target).execute();
    const boss = await openSession("destino@fogarr.test");
    expect((await call("POST", "/api/v1/admin/confirmation", { password: PASSWORD }, { cookie: boss })).status).toBe(200);
    const retire = async () => (await call("PATCH", `/api/v1/admin/users/${target}`, { isInstanceAdmin: false }, { cookie: boss })).json;
    const { accountId } = await db().selectFrom("core_account").select("accountId").where("userId", "=", id).where("providerId", "=", "oidc").executeTakeFirstOrThrow();
    const relink = (value: string) => db().updateTable("core_account").set({ accountId: value }).where("userId", "=", id).where("providerId", "=", "oidc").execute();
    await relink("https://otro.test#solo-sso");
    expect(await retire()).toMatchObject({ code: "LAST_ADMIN" });
    await relink(accountId);
    expect(await retire()).toMatchObject({ user: { isInstanceAdmin: false } });
    await db().updateTable("core_user").set({ isInstanceAdmin: true }).where("id", "in", others.map((row) => row.id)).execute();
    // Quien aún no administra no trae la confirmación de antes.
    await db().updateTable("core_user").set({ isInstanceAdmin: false }).where("id", "=", id).execute();
    const plain = await enter();
    await db().updateTable("core_user").set({ isInstanceAdmin: true }).where("id", "=", id).execute();
    await rejected(plain, "signIn");
    await db().updateTable("core_user").set({ isInstanceAdmin: false }).where("id", "=", id).execute();
  });

  // ------------------------------------------------------------------ Cuenta desactivada

  it("RF-NUC-16, RF-NUC-18 (cuenta desactivada): la vuelta del proveedor no abre sesión, y un vínculo empezado antes no se completa", async () => {
    const { id } = await linkedUser("apagada@fogarr.test", "apagada");
    const pendingId = await insertUser("a-medias@fogarr.test");
    provider.setIdentity(identityOf("a-medias", "a-medias@fogarr.test"));
    const begun = await begin({ link: true, cookie: await openSession("a-medias@fogarr.test") });
    const back = await visit(begun.url);
    await db().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "in", [id, pendingId]).execute();
    await db().deleteFrom("core_session").where("userId", "in", [id, pendingId]).execute();

    expect(await sso(identityOf("apagada", "apagada@fogarr.test"))).toMatchObject({ error: "failed", session: null });
    const linked = await call("GET", back, undefined, { cookie: begun.cookie });
    expect(sessionOf(linked.setCookies)).toBeNull();
    expect((await ssoAccounts()).filter((account) => account.userId === pendingId)).toEqual([]);
    expect(await db().selectFrom("core_session").select("id").where("userId", "in", [id, pendingId]).execute()).toEqual([]);
  });
});
