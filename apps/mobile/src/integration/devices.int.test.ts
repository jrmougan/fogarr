import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import type { DeviceCredentials } from "@fogarr/core/contract";
import {
  createDeviceApiClient,
  createPublicApiClient,
  type ClientIdentity,
} from "@/core/api/client";
import { createDeviceAuth, type DeviceAuth } from "@/core/auth/device-auth";
import {
  createPairingFlow,
  type PairingFlow,
  type RedeemCode,
} from "@/core/auth/pairing";
import { memoryCredentialStore } from "@/core/auth/stored-credentials";
import { openFromPush } from "@/core/push/open";
import { createPushRegistration, type PushRegistration } from "@/core/push/registration";

// LA APLICACIÓN contra el SERVIDOR REAL. El servidor compilado (`apps/server/dist`) se
// arranca como un proceso aparte, igual que en la prueba de extremo a extremo de la web: la
// aplicación no importa nada del servidor, solo habla HTTP con él. Lo que se prueba es el
// código de la aplicación (sin React Native): emparejamiento A y B, cliente con credencial,
// renovación serializada, respuesta perdida, revocación y «Desvincular este dispositivo».
// Las piezas de la web (registro, sesión, crear el código) se hacen con `fetch`, como el e2e.
// Avisos push (RF-NUC-91) y bandeja (RF-NUC-90): el registro del *token* y la apertura de un
// aviso son el código de la aplicación; el permiso y el *token* de Expo, falsos. El servidor
// va con FOGARR_PUSH=expo y SIN trabajador (`FOGARR_WORKER=off`): no entrega nada ni llama a
// Expo, y al acabar se desvinculan los dispositivos con *token* (borra los *tokens*).

const DATABASE_URL = process.env["DATABASE_URL"];
const SERVER_DIR = path.resolve(__dirname, "../../../server");
const PORT = 3300 + Math.floor(Math.random() * 600);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSWORD = "contraseña-larga-de-prueba-movil";
const IDENTITY: ClientIdentity = {
  version: "0.1.0",
  os: "android",
  build: "1",
};
const DEVICE = {
  name: "Pixel de pruebas",
  platform: "ANDROID" as const,
  appVersion: "0.1.0",
  apiRevision: 17,
};

if (!DATABASE_URL && process.env["CI"])
  throw new Error(
    "Las pruebas de integración de la aplicación necesitan DATABASE_URL",
  );

const nodeRandom = (count: number) => new Uint8Array(randomBytes(count));
const nodeSha256 = async (ascii: string) =>
  new Uint8Array(createHash("sha256").update(ascii, "ascii").digest());

let ipCounter = 0;
/**
 * Una IP nueva por llamada de la «web» y por «móvil» (el servidor confía en `X-Forwarded-For`
 * en esta prueba). Segundo octeto al azar: cada ejecución usa IP nuevas, porque los límites
 * de peticiones persisten en la base de datos.
 */
const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}`;
const freshIp = () => {
  ipCounter += 1;
  return `${ipPrefix}.${Math.floor(ipCounter / 250) % 250}.${ipCounter % 250}`;
};

async function web(
  method: string,
  route: string,
  body?: unknown,
  cookie?: string,
): Promise<Response> {
  return fetch(`${ORIGIN}${route}`, {
    method,
    headers: {
      origin: ORIGIN,
      "x-forwarded-for": freshIp(),
      "x-fogarr-client": "web/0.1.0",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(cookie ? { cookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Cuenta nueva (registro abierto en esta prueba) con su sesión web. */
async function newWebUser(
  name: string,
): Promise<{ email: string; cookie: string }> {
  const email = `${name.toLowerCase()}-${Date.now()}-${ipCounter}@movil.test`;
  const registered = await web("POST", "/api/v1/register", {
    name,
    email,
    password: PASSWORD,
  });
  expect(registered.status).toBe(202);
  const signIn = await web("POST", "/api/auth/sign-in/email", {
    email,
    password: PASSWORD,
  });
  expect(signIn.status).toBe(200);
  const cookie = signIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0] as string)
    .find((value) => /session_token|fogarr_session/.test(value));
  if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
  return { email, cookie };
}

async function createPairing(
  cookie: string,
  body: unknown = {},
): Promise<{ code: string; serverUrl: string }> {
  const response = await web("POST", "/api/v1/devices/pairings", body, cookie);
  expect(response.status).toBe(201);
  return (await response.json()) as { code: string; serverUrl: string };
}

/** La aplicación: almacén seguro simulado, credencial, emparejamiento y cliente con credencial. */
function mobileApp(
  options: {
    refresh?: (refreshToken: string) => Promise<DeviceCredentials>;
  } = {},
) {
  const store = memoryCredentialStore();
  // Cada «móvil» sale con su propia IP: los límites del canje y de la renovación van por IP
  // y se guardan en la base de datos, que comparten esta prueba, sus repeticiones y el e2e.
  const ip = freshIp();
  const viaOwnIp = (request: Request, init?: RequestInit) => {
    const outgoing = new Request(request, init);
    outgoing.headers.set("x-forwarded-for", ip);
    return fetch(outgoing);
  };
  const publicClient = createPublicApiClient({
    serverUrl: ORIGIN,
    identity: IDENTITY,
    locale: "es",
    fetch: viaOwnIp,
  });
  const counters = { refresh: 0, revoked: 0 };
  const auth: DeviceAuth = createDeviceAuth({
    store,
    refresh: (refreshToken) => {
      counters.refresh += 1;
      return options.refresh
        ? options.refresh(refreshToken)
        : publicClient.core.devices.token({
            grant: "refresh_token",
            refreshToken,
          });
    },
    fetch: viaOwnIp,
    onRevoked: () => {
      counters.revoked += 1;
    },
    sleep: async () => {},
  });
  const redeem: RedeemCode = async ({
    serverUrl,
    code,
    codeVerifier,
    device,
  }) => {
    const credentials = await publicClient.core.devices.token({
      grant: "pairing_code",
      code,
      ...(codeVerifier ? { codeVerifier } : {}),
      device,
    });
    await auth.adopt(credentials);
    return { serverUrl, credentials };
  };
  const pairing: PairingFlow = createPairingFlow({
    random: nodeRandom,
    sha256: nodeSha256,
    redeem,
  });
  const api = createDeviceApiClient({
    serverUrl: ORIGIN,
    identity: IDENTITY,
    locale: "es",
    auth,
  });
  return { store, auth, pairing, api, publicClient, counters };
}

/** Empareja por el flujo B con un usuario nuevo. */
async function pairedApp(
  name: string,
  options: Parameters<typeof mobileApp>[0] = {},
) {
  const user = await newWebUser(name);
  const app = mobileApp(options);
  const { code } = await createPairing(user.cookie);
  const outcome = await app.pairing.redeemCode(ORIGIN, code, DEVICE);
  if (!outcome.ok) throw new Error(`no se pudo emparejar: ${outcome.reason}`);
  return { ...app, user };
}

/** Simula que el *token* de acceso ya no vale para el servidor (caducado allí). */
async function spoilAccessToken(app: ReturnType<typeof mobileApp>) {
  const current = app.auth.current();
  if (!current) throw new Error("sin credenciales");
  await app.store.save({ ...current, accessToken: `fgd_a_${"x".repeat(43)}` });
  await app.auth.load();
}

(DATABASE_URL ? describe : describe.skip)(
  "aplicación contra el servidor real: emparejamiento y credenciales",
  () => {
    let server: ChildProcess | null = null;
    let dataDir = "";
    let serverLog = "";
    const withPushToken: Array<{ api: ReturnType<typeof mobileApp>["api"] }> = [];

    beforeAll(async () => {
      const main = path.join(SERVER_DIR, "dist/main.js");
      const cli = path.join(SERVER_DIR, "dist/cli.js");
      if (!existsSync(main) || !existsSync(cli))
        throw new Error(
          "Falta el servidor compilado: ejecuta `pnpm build` antes",
        );
      dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-mobile-int-"));
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "production",
        PORT: String(PORT),
        DATABASE_URL: DATABASE_URL as string,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-movil-0123456789abcdef0123456789abcdef0123",
        FOGARR_INSTANCE_NAME: "Casa de pruebas (móvil)",
        FOGARR_LOG_LEVEL: "warn",
        FOGARR_INSECURE_COOKIES: "true",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_REGISTRATION: "open",
        FOGARR_WORKER: "off",
        FOGARR_PUSH: "expo",
        FOGARR_BACKUP_CRON: "off",
        FOGARR_DATA_DIR: dataDir,
      };
      const migrated = spawnSync(process.execPath, [cli, "migrate"], {
        env,
        encoding: "utf8",
      });
      if (migrated.status !== 0)
        throw new Error(
          `fogarr migrate ha fallado:\n${migrated.stdout}\n${migrated.stderr}`,
        );
      const child = spawn(process.execPath, [main], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      server = child;
      child.stdout?.on(
        "data",
        (chunk: Buffer) => (serverLog += chunk.toString()),
      );
      child.stderr?.on(
        "data",
        (chunk: Buffer) => (serverLog += chunk.toString()),
      );
      for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
          if ((await fetch(`${ORIGIN}/api/v1/meta`)).ok) return;
        } catch {
          // Aún arrancando.
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error(`El servidor no ha arrancado:\n${serverLog}`);
    });

    afterAll(async () => {
      // Ningún *token* push queda en la base: si algún trabajador la atendiera después, no
      // enviaría nada.
      for (const app of withPushToken) await app.api.core.devices.clearPushToken({}).catch(() => undefined);
      if (server && server.exitCode === null) {
        const exited = new Promise((resolve) => server?.once("exit", resolve));
        server.kill("SIGTERM");
        await exited;
      }
      if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    });

    it("RF-NUC-152, RF-NUC-158: meta con el cliente de la aplicación responde como fogarr y es compatible", async () => {
      const meta = await mobileApp().publicClient.core.meta.get({});
      expect(meta.app).toBe("fogarr");
      expect(meta.instanceName).toBe("Casa de pruebas (móvil)");
      expect(meta.features.devicePairing).toBe(true);
    });

    it("RF-NUC-154, RF-NUC-155: flujo B — canjea el código del QR, guarda la credencial y llama a la API con ella", async () => {
      const user = await newWebUser("Bea");
      const app = mobileApp();
      const { code, serverUrl } = await createPairing(user.cookie);
      expect(serverUrl).toBe(ORIGIN);
      const outcome = await app.pairing.redeemCode(ORIGIN, code, DEVICE);
      expect(outcome.ok).toBe(true);
      const stored = JSON.parse(app.store.raw() as string) as Record<
        string,
        unknown
      >;
      expect(stored["accessToken"]).toMatch(/^fgd_a_/);
      expect(stored["refreshToken"]).toMatch(/^fgd_r_/);

      const me = await app.api.core.me.get({});
      expect(me.email).toBe(user.email);
      const households = await app.api.core.households.list({});
      expect(households.items.length).toBeGreaterThan(0);
      const detail = await app.api.core.households.get({
        householdId: households.items[0]?.id as string,
      });
      expect(Array.isArray(detail.modules)).toBe(true);
      // El servidor ve el dispositivo con lo que la aplicación dijo de sí misma.
      const devices = await app.api.core.devices.list({});
      expect(devices.items).toEqual([
        expect.objectContaining({
          name: DEVICE.name,
          platform: "ANDROID",
          current: true,
        }),
      ]);

      // El mismo código no sirve dos veces.
      const again = await mobileApp().pairing.redeemCode(ORIGIN, code, DEVICE);
      expect(again).toEqual({ ok: false, reason: "code-invalid" });
    });

    it("RF-NUC-153: flujo A — la web aprueba con el reto, vuelve por fogarr://pair y la aplicación canjea con su verificador", async () => {
      const user = await newWebUser("Ana");
      const app = mobileApp();
      const { pairUrl } = await app.pairing.start(ORIGIN, DEVICE);
      const params = new URL(pairUrl).searchParams;
      expect(new URL(pairUrl).origin + new URL(pairUrl).pathname).toBe(
        `${ORIGIN}/pair`,
      );

      // Lo que hace la página /pair al pulsar «Vincular».
      const { code } = await createPairing(user.cookie, {
        codeChallenge: params.get("challenge"),
        codeChallengeMethod: "S256",
        deviceName: params.get("device"),
        platform: "ANDROID",
      });
      const returnUrl = `fogarr://pair?code=${encodeURIComponent(code)}&state=${encodeURIComponent(params.get("state") as string)}`;

      // Una vuelta con otro state se ignora y no gasta el código.
      expect(
        app.pairing.handleReturn(
          `fogarr://pair?code=${encodeURIComponent(code)}&state=${"z".repeat(43)}`,
        ),
      ).toBeNull();
      const outcome = await app.pairing.handleReturn(returnUrl);
      expect(outcome?.ok).toBe(true);
      expect((await app.api.core.me.get({})).email).toBe(user.email);

      // Repetir la vuelta no canjea otra vez (y el código ya está gastado en el servidor).
      expect(await app.pairing.handleReturn(returnUrl)).toEqual(outcome);
    });

    it("RF-NUC-153: el código del flujo A no sirve sin el verificador de quien lo pidió", async () => {
      const user = await newWebUser("Eva");
      const victim = mobileApp();
      const { pairUrl } = await victim.pairing.start(ORIGIN, DEVICE);
      const params = new URL(pairUrl).searchParams;
      const { code } = await createPairing(user.cookie, {
        codeChallenge: params.get("challenge"),
        deviceName: "Móvil",
        platform: "ANDROID",
      });
      // Otra aplicación que intercepta el código no tiene el verificador.
      const thief = mobileApp();
      expect(await thief.pairing.redeemCode(ORIGIN, code, DEVICE)).toEqual({
        ok: false,
        reason: "code-invalid",
      });
    });

    it("RF-NUC-155: renueva antes de que caduque y con 401 UNAUTHORIZED, una sola vez para N peticiones simultáneas", async () => {
      const app = await pairedApp("Carla");
      const first = app.auth.current();
      // Faltan menos de 5 minutos: se renueva antes de enviar.
      await app.store.save({
        ...(first as NonNullable<typeof first>),
        accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      await app.auth.load();
      await app.api.core.me.get({});
      expect(app.counters.refresh).toBe(1);
      expect(app.auth.current()?.refreshToken).not.toBe(first?.refreshToken);

      // El servidor ya no acepta el token de acceso: 8 peticiones a la vez → una renovación.
      await spoilAccessToken(app);
      const results = await Promise.all(
        Array.from({ length: 8 }, () => app.api.core.me.get({})),
      );
      expect(results.every((me) => me.email === app.user.email)).toBe(true);
      expect(app.counters.refresh).toBe(2);
      expect(app.counters.revoked).toBe(0);
    });

    it("RF-NUC-155: si se pierde la respuesta de la renovación, reintenta con el mismo token y el dispositivo sigue vivo", async () => {
      let lose = true;
      const lossyIp = freshIp();
      let publicClient: ReturnType<typeof createPublicApiClient> | null = null;
      const app = await pairedApp("Dani", {
        refresh: async (refreshToken) => {
          publicClient ??= createPublicApiClient({
            serverUrl: ORIGIN,
            identity: IDENTITY,
            fetch: (request, init) => {
              const outgoing = new Request(request, init);
              outgoing.headers.set("x-forwarded-for", lossyIp);
              return fetch(outgoing);
            },
          });
          const credentials = await publicClient.core.devices.token({
            grant: "refresh_token",
            refreshToken,
          });
          if (lose) {
            lose = false;
            throw new TypeError("Network request failed");
          }
          return credentials;
        },
      });
      await spoilAccessToken(app);
      expect((await app.api.core.me.get({})).email).toBe(app.user.email);
      expect(app.counters.refresh).toBe(2);
      expect(app.counters.revoked).toBe(0);
      // Y sigue funcionando después (no se ha detectado reutilización).
      await spoilAccessToken(app);
      expect((await app.api.core.me.get({})).email).toBe(app.user.email);
    });

    it("RF-NUC-157: revocado desde la web, la siguiente petición recibe DEVICE_REVOKED y la aplicación lo borra todo", async () => {
      const app = await pairedApp("Elena");
      const device = (await app.api.core.devices.list({})).items[0];
      const revoked = await web(
        "DELETE",
        `/api/v1/me/devices/${device?.id}`,
        undefined,
        app.user.cookie,
      );
      expect(revoked.status).toBe(200);
      await expect(app.api.core.me.get({})).rejects.toMatchObject({
        status: 401,
        code: "DEVICE_REVOKED",
      });
      expect(app.store.raw()).toBeNull();
      expect(app.auth.current()).toBeNull();
      expect(app.counters.revoked).toBe(1);
    });

    it("RF-NUC-156: «Desvincular este dispositivo» revoca en el servidor; el token guardado deja de servir", async () => {
      const app = await pairedApp("Fran");
      const saved = app.auth.current();
      await expect(
        app.api.core.devices.removeCurrent({}),
      ).resolves.toMatchObject({ revoked: true });
      await app.auth.forget();
      expect(app.store.raw()).toBeNull();
      // Aunque alguien hubiera copiado el token, el servidor ya no lo acepta.
      const response = await fetch(`${ORIGIN}/api/v1/me`, {
        headers: { authorization: `Bearer ${saved?.accessToken}` },
      });
      expect(response.status).toBe(401);
      expect(((await response.json()) as { code: string }).code).toBe(
        "DEVICE_REVOKED",
      );
    });

    // -------------------------------------------------------------- Avisos push y bandeja

    let tokenCounter = 0;
    const fakeExpoToken = () => `ExponentPushToken[movil${Date.now().toString(36)}${(tokenCounter += 1)}]`;
    /** El registro de la aplicación con el permiso concedido y un *token* falso que se puede cambiar. */
    function pushFor(app: { api: ReturnType<typeof mobileApp>["api"] }, initial = fakeExpoToken()) {
      let token = initial;
      const prefs = new Map<string, string>();
      const registration: PushRegistration = createPushRegistration({
        port: { getPermission: async () => "granted", requestPermission: async () => "granted", getToken: async () => token },
        api: {
          setPushToken: (value) => app.api.core.devices.setPushToken({ token: value }),
          clearPushToken: () => app.api.core.devices.clearPushToken({}),
        },
        prefs: { get: (key) => prefs.get(key) ?? null, set: (key, value) => void prefs.set(key, value), remove: (key) => void prefs.delete(key) },
        available: () => true,
        choiceKey: "push.choice",
        askedKey: "push.asked",
      });
      withPushToken.push(app);
      return { registration, setToken: (value: string) => (token = value), token: () => token };
    }
    const currentDevice = async (app: { api: ReturnType<typeof mobileApp>["api"] }) =>
      (await app.api.core.devices.list({})).items.find((device) => device.current);

    it("RF-NUC-91 (a): la aplicación registra su token push con la credencial del dispositivo, lo renueva si cambia y lo borra al desactivar; la web no puede", async () => {
      const meta = await mobileApp().publicClient.core.meta.get({});
      expect(meta.features.push).toBe("expo");
      const app = await pairedApp("Gala");
      const other = mobileApp();
      const { code } = await createPairing(app.user.cookie);
      expect((await other.pairing.redeemCode(ORIGIN, code, DEVICE)).ok).toBe(true);

      const push = pushFor(app);
      expect(await push.registration.sync({ ask: true })).toBe("on");
      expect(await currentDevice(app)).toMatchObject({ pushEnabled: true });
      // El otro dispositivo de la misma cuenta no se toca.
      expect(await currentDevice(other)).toMatchObject({ pushEnabled: false });
      // Ninguna respuesta lleva el token.
      const listed = await web("GET", "/api/v1/me/devices", undefined, app.user.cookie);
      expect(await listed.text()).not.toContain(push.token());

      // El sistema cambia el token: se registra el nuevo.
      push.setToken(fakeExpoToken());
      expect(await push.registration.sync()).toBe("on");
      expect(await currentDevice(app)).toMatchObject({ pushEnabled: true });

      // Con la sesión web, 403.
      const fromWeb = await web("PUT", "/api/v1/me/devices/current/push-token", { token: fakeExpoToken() }, app.user.cookie);
      expect(fromWeb.status).toBe(403);

      expect(await push.registration.disable()).toBe("off");
      expect(await currentDevice(app)).toMatchObject({ pushEnabled: false });
      expect(await push.registration.sync()).toBe("off");
      expect(await currentDevice(app)).toMatchObject({ pushEnabled: false });
    });

    it("RF-NUC-91 (e): aviso de prueba desde la aplicación — 202 con token; 409 PUSH_NOT_ENABLED sin él; no se entrega sin trabajador", async () => {
      const app = await pairedApp("Hugo");
      const device = await currentDevice(app);
      await expect(app.api.core.devices.testPush({ deviceId: device?.id as string })).rejects.toMatchObject({ status: 409, code: "PUSH_NOT_ENABLED" });
      await pushFor(app).registration.sync({ ask: true });
      await expect(app.api.core.devices.testPush({ deviceId: device?.id as string })).resolves.toEqual({ queued: true });
      await app.api.core.devices.clearPushToken({});
    });

    it("RF-NUC-91 (a), RF-NUC-156: al desvincular, el servidor borra el token; volver a vincular el mismo móvil lo mueve al emparejamiento nuevo", async () => {
      const app = await pairedApp("Ines");
      const push = pushFor(app);
      await push.registration.sync({ ask: true });
      const oldDevice = await currentDevice(app);
      await app.api.core.devices.removeCurrent({});
      await app.auth.forget();
      push.registration.forget();

      const again = mobileApp();
      const { code } = await createPairing(app.user.cookie);
      expect((await again.pairing.redeemCode(ORIGIN, code, DEVICE)).ok).toBe(true);
      const repush = pushFor(again, push.token());
      expect(await repush.registration.sync({ ask: true })).toBe("on");
      const list = await web("GET", "/api/v1/me/devices", undefined, app.user.cookie);
      const items = ((await list.json()) as { items: Array<{ id: string; pushEnabled: boolean }> }).items;
      expect(items.find((item) => item.id === oldDevice?.id)).toBeUndefined();
      expect(items.filter((item) => item.pushEnabled)).toHaveLength(1);
    });

    it("RF-NUC-90, RF-NUC-91 (d): bandeja en la aplicación — lista, contador, abrir un aviso (marca leída y lleva a su ruta) y marcar todo", async () => {
      const app = await pairedApp("Julia");
      await pushFor(app).registration.sync({ ask: true });
      // Un hogar de Julia al que se une otra persona: Julia recibe «Nuevo miembro».
      const created = await web("POST", "/api/v1/households", { name: "Casa de Julia", type: "HOME" }, app.user.cookie);
      expect(created.status).toBe(201);
      const householdId = ((await created.json()) as { id: string }).id;
      const invited = async () => {
        const invite = await web("POST", `/api/v1/households/${householdId}/invites`, { expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, app.user.cookie);
        expect(invite.status).toBe(201);
        const guest = await newWebUser("Kai");
        const claimed = await web("POST", "/api/v1/invites/claim", { token: ((await invite.json()) as { token: string }).token }, guest.cookie);
        expect(claimed.status).toBe(200);
      };
      await invited();
      await invited();

      const { count } = await app.api.core.notifications.unreadCount({ householdId });
      expect(count).toBe(2);
      const page = await app.api.core.notifications.list({ householdId });
      expect(page.items).toHaveLength(2);
      const [first] = page.items;
      expect(first).toMatchObject({ type: "core.member.joined", readAt: null });

      // Un aviso tocado con los datos que llegarían del servicio push.
      const navigated: string[] = [];
      const outcome = await openFromPush(
        { notificationId: first?.id, path: `/h/${householdId}/notifications` },
        {
          getNotification: (household, notificationId) => app.api.core.notifications.get({ householdId: household, notificationId }),
          markRead: (household, notificationId) => app.api.core.notifications.markRead({ householdId: household, ids: [notificationId] }),
          navigate: (target) => void navigated.push(target),
        },
      );
      expect(outcome).toBe("opened");
      expect(navigated).toHaveLength(1);
      expect(navigated[0]).toMatch(new RegExp(`^/h/${householdId}/`));
      expect((await app.api.core.notifications.unreadCount({ householdId })).count).toBe(1);

      // Uno que no existe lleva a la bandeja.
      const missing: string[] = [];
      await openFromPush(
        { notificationId: "no_existe_0000", path: `/h/${householdId}/members` },
        {
          getNotification: (household, notificationId) => app.api.core.notifications.get({ householdId: household, notificationId }),
          markRead: async () => undefined,
          navigate: (target) => void missing.push(target),
        },
      );
      expect(missing).toEqual([`/h/${householdId}/notifications`]);

      await expect(app.api.core.notifications.markRead({ householdId })).resolves.toMatchObject({ marked: 1, unreadCount: 0 });
      await app.api.core.devices.clearPushToken({});
    });
  },
);
