import { describe, expect, it, jest } from "@jest/globals";
import type { DeviceCredentials } from "@fogarr/core/contract";
import {
  createDeviceAuth,
  DeviceRevokedError,
  NotPairedError,
  REFRESH_MARGIN_MS,
  RefreshUnavailableError,
  type DeviceAuthOptions,
  type StoredCredentials,
} from "./device-auth";
import { memoryCredentialStore } from "./stored-credentials";

const NOW = Date.parse("2026-12-10T10:00:00.000Z");
const HOUR = 60 * 60_000;

function issued(n: number, expiresAt = NOW + HOUR): DeviceCredentials {
  return {
    deviceId: "dev_1",
    accessToken: `fgd_a_access${n}`,
    accessTokenExpiresAt: new Date(expiresAt).toISOString(),
    refreshToken: `fgd_r_refresh${n}`,
    user: { id: "u1", name: "Ana", email: null, locale: "es" },
  };
}

const stored = (n: number, expiresAt?: number): StoredCredentials => {
  const { user, ...rest } = issued(n, expiresAt);
  return { ...rest, user: { id: user.id, name: user.name, email: user.email } };
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, code: string) => json(status, { defined: true, code, status, message: code });

/**
 * Servidor falso: acepta solo el *token* de acceso vigente y, al renovar, rota como el real
 * (el anterior vale 60 s). Cuenta las renovaciones y las peticiones.
 */
function fakeServer(options: { initial?: number; revoked?: boolean } = {}) {
  let generation = options.initial ?? 1;
  let previousRefresh: string | null = null;
  let revoked = options.revoked ?? false;
  const refreshCalls: string[] = [];
  const requests: Array<{ url: string; authorization: string | null; body: string }> = [];
  return {
    refreshCalls,
    requests,
    revoke: () => {
      revoked = true;
    },
    /** `devices.token` (refresh_token) como lo haría el cliente sin credencial. */
    async refresh(refreshToken: string): Promise<DeviceCredentials> {
      refreshCalls.push(refreshToken);
      if (revoked) throw { status: 401, code: "DEVICE_REVOKED" };
      const current = refreshToken === `fgd_r_refresh${generation}`;
      // Dentro de la gracia, el anterior emite otro par sin alargar el margen (RF-NUC-155).
      if (!current && refreshToken !== previousRefresh) throw { status: 401, code: "UNAUTHORIZED" };
      if (current) previousRefresh = refreshToken;
      generation += 1;
      return issued(generation);
    },
    async fetch(request: Request): Promise<Response> {
      const body = await request.clone().text();
      requests.push({ url: request.url, authorization: request.headers.get("authorization"), body });
      if (revoked) return apiError(401, "DEVICE_REVOKED");
      if (request.headers.get("authorization") !== `Bearer fgd_a_access${generation}`) return apiError(401, "UNAUTHORIZED");
      return json(200, { ok: true, body });
    },
  };
}

function setup(options: Partial<DeviceAuthOptions> & { credentials?: StoredCredentials | null; server?: ReturnType<typeof fakeServer> } = {}) {
  const server = options.server ?? fakeServer();
  const store = memoryCredentialStore(options.credentials === undefined ? stored(1) : options.credentials);
  const onRevoked = jest.fn<() => void>();
  const onClientTooOld = jest.fn<() => void>();
  let clock = NOW;
  const sleeps: number[] = [];
  const auth = createDeviceAuth({
    store,
    refresh: (token) => server.refresh(token),
    fetch: (request) => server.fetch(request),
    onRevoked,
    onClientTooOld,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    ...options,
  });
  return { auth, server, store, onRevoked, onClientTooOld, sleeps, advance: (ms: number) => (clock += ms) };
}

/**
 * El servidor deja de aceptar el *token* de acceso 1 antes de lo que la aplicación cree (su
 * reloj va adelantado, por ejemplo); el de refresco 1 sigue valiendo.
 */
function rejectingAccess1(server: ReturnType<typeof fakeServer>) {
  return async (request: Request) => {
    if (request.headers.get("authorization") === "Bearer fgd_a_access1") {
      server.requests.push({ url: request.url, authorization: request.headers.get("authorization"), body: await request.clone().text() });
      return apiError(401, "UNAUTHORIZED");
    }
    return server.fetch(request);
  };
}

const post = (body = "{}") => new Request("https://casa.ejemplo.org/api/v1/households", { method: "POST", body, headers: { "content-type": "application/json" } });

describe("RF-NUC-155: credencial de dispositivo en la aplicación", () => {
  it("envía Authorization: Bearer con el token de acceso vigente", async () => {
    const { auth, server } = setup();
    expect(await auth.load()).toBe(true);
    const response = await auth.fetch(post());
    expect(response.status).toBe(200);
    expect(server.requests[0]?.authorization).toBe("Bearer fgd_a_access1");
    expect(server.refreshCalls).toEqual([]);
  });

  it("sin credenciales no envía nada", async () => {
    const { auth, server } = setup({ credentials: null });
    expect(await auth.load()).toBe(false);
    await expect(auth.fetch(post())).rejects.toBeInstanceOf(NotPairedError);
    expect(server.requests).toEqual([]);
  });

  it("renueva antes de enviar si faltan menos de 5 minutos para caducar, y guarda lo nuevo en el almacén", async () => {
    const { auth, server, store } = setup({ credentials: stored(1, NOW + REFRESH_MARGIN_MS - 1) });
    await auth.load();
    await auth.fetch(post());
    expect(server.refreshCalls).toEqual(["fgd_r_refresh1"]);
    expect(server.requests[0]?.authorization).toBe("Bearer fgd_a_access2");
    expect(JSON.parse(store.raw() as string)).toMatchObject({ accessToken: "fgd_a_access2", refreshToken: "fgd_r_refresh2" });
  });

  it("ante 401 UNAUTHORIZED renueva y repite la petición con el mismo cuerpo", async () => {
    const server = fakeServer();
    const { auth } = setup({ server, fetch: rejectingAccess1(server) });
    await auth.load();
    const response = await auth.fetch(post('{"name":"Casa"}'));
    expect(response.status).toBe(200);
    expect(server.refreshCalls).toEqual(["fgd_r_refresh1"]);
    expect(server.requests.map((request) => [request.authorization, request.body])).toEqual([
      ["Bearer fgd_a_access1", '{"name":"Casa"}'],
      ["Bearer fgd_a_access2", '{"name":"Casa"}'],
    ]);
  });

  it("N peticiones simultáneas con 401 provocan UNA sola renovación y todas se repiten con el token nuevo", async () => {
    const server = fakeServer();
    const { auth } = setup({ server, fetch: rejectingAccess1(server) });
    await auth.load();
    const bodies = Array.from({ length: 8 }, (_, index) => `{"n":${index}}`);
    const responses = await Promise.all(bodies.map((body) => auth.fetch(post(body))));
    expect(responses.map((response) => response.status)).toEqual(bodies.map(() => 200));
    expect(server.refreshCalls).toEqual(["fgd_r_refresh1"]);
    const retried = server.requests.filter((request) => request.authorization === "Bearer fgd_a_access2");
    expect(retried.map((request) => request.body).sort()).toEqual([...bodies].sort());
  });

  it("varias renovaciones pedidas a la vez comparten la misma", async () => {
    const { auth, server } = setup();
    await auth.load();
    const [a, b, c] = await Promise.all([auth.refresh(), auth.refresh(), auth.refresh("fgd_a_access1")]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(server.refreshCalls).toHaveLength(1);
    // Con el token ya renovado por otra petición, no se renueva otra vez.
    await auth.refresh("fgd_a_access1");
    expect(server.refreshCalls).toHaveLength(1);
  });

  it("respuesta perdida al renovar: reintenta con el MISMO token de refresco dentro de la gracia", async () => {
    const server = fakeServer();
    let lose = 2;
    const refresh = async (token: string) => {
      const credentials = await server.refresh(token);
      if (lose > 0) {
        lose -= 1;
        // El servidor rotó, pero la respuesta no llegó (túnel).
        throw new TypeError("Network request failed");
      }
      return credentials;
    };
    const { auth, sleeps, store } = setup({ server, refresh, credentials: stored(1, NOW + 60_000) });
    await auth.load();
    const response = await auth.fetch(post());
    expect(response.status).toBe(200);
    expect(server.refreshCalls).toEqual(["fgd_r_refresh1", "fgd_r_refresh1", "fgd_r_refresh1"]);
    expect(sleeps.reduce((total, ms) => total + ms, 0)).toBeLessThan(60_000);
    expect(JSON.parse(store.raw() as string).refreshToken).toBe(auth.current()?.refreshToken);
  });

  it("si la renovación sigue sin respuesta, se rinde dentro del margen y conserva las credenciales", async () => {
    const refresh = jest.fn(async () => {
      throw new TypeError("Network request failed");
    });
    const { auth, sleeps, store, onRevoked } = setup({ refresh, credentials: stored(1, NOW + 60_000) });
    await auth.load();
    // El token de acceso aún vale: se usa mientras tanto.
    expect(await auth.accessToken()).toBe("fgd_a_access1");
    expect(sleeps.reduce((total, ms) => total + ms, 0)).toBeLessThan(40_000);
    await expect(auth.refresh()).rejects.toBeInstanceOf(RefreshUnavailableError);
    expect(store.raw()).not.toBeNull();
    expect(onRevoked).not.toHaveBeenCalled();
  });

  it("un 429 al renovar no se reintenta en bucle", async () => {
    const refresh = jest.fn(async (): Promise<DeviceCredentials> => {
      throw { status: 429, code: "RATE_LIMITED" };
    });
    const { auth } = setup({ refresh, credentials: stored(1, NOW - 1) });
    await auth.load();
    await expect(auth.accessToken()).rejects.toBeInstanceOf(RefreshUnavailableError);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("un segundo 401 UNAUTHORIZED tras renovar se devuelve sin entrar en bucle", async () => {
    const server = fakeServer();
    const fetch = async () => apiError(401, "UNAUTHORIZED");
    const { auth } = setup({ server, fetch });
    await auth.load();
    const response = await auth.fetch(post());
    expect(response.status).toBe(401);
    expect(server.refreshCalls).toHaveLength(1);
  });

  it("los errores no contienen tokens", async () => {
    const { auth } = setup({ credentials: null });
    await auth.load();
    const error = await auth.accessToken().catch((caught: unknown) => caught);
    expect(String((error as Error).message)).not.toMatch(/fgd_/);
    expect(new DeviceRevokedError().message).not.toMatch(/fgd_/);
  });
});

describe("RF-NUC-157: revocación en la aplicación", () => {
  it("401 DEVICE_REVOKED en una petición borra las credenciales y avisa una sola vez", async () => {
    const server = fakeServer();
    const { auth, store, onRevoked } = setup({ server });
    await auth.load();
    server.revoke();
    const responses = await Promise.all([auth.fetch(post()), auth.fetch(post()), auth.fetch(post())]);
    expect(responses.every((response) => response.status === 401)).toBe(true);
    expect(store.raw()).toBeNull();
    expect(auth.current()).toBeNull();
    expect(onRevoked).toHaveBeenCalledTimes(1);
    expect(server.refreshCalls).toEqual([]);
    await expect(auth.fetch(post())).rejects.toBeInstanceOf(NotPairedError);
  });

  it("DEVICE_REVOKED al renovar también lo borra todo", async () => {
    const server = fakeServer();
    server.revoke();
    const { auth, store, onRevoked } = setup({ server, credentials: stored(1, NOW - 1) });
    await auth.load();
    await expect(auth.accessToken()).rejects.toBeInstanceOf(DeviceRevokedError);
    expect(store.raw()).toBeNull();
    expect(onRevoked).toHaveBeenCalledTimes(1);
  });

  it("un token de refresco que el servidor ya no reconoce deja el dispositivo desvinculado", async () => {
    const { auth, store, onRevoked } = setup({ server: fakeServer({ initial: 5 }), credentials: stored(1, NOW - 1) });
    await auth.load();
    await expect(auth.accessToken()).rejects.toBeInstanceOf(DeviceRevokedError);
    expect(store.raw()).toBeNull();
    expect(onRevoked).toHaveBeenCalledTimes(1);
  });

  it("desvincular a mano borra sin avisar como revocación", async () => {
    const { auth, store, onRevoked } = setup();
    await auth.load();
    await auth.forget();
    expect(store.raw()).toBeNull();
    expect(onRevoked).not.toHaveBeenCalled();
  });
});

describe("RF-NUC-158: cliente demasiado antiguo", () => {
  it("un 426 activa la pantalla de bloqueo y no toca las credenciales", async () => {
    const fetch = async () => apiError(426, "CLIENT_TOO_OLD");
    const { auth, onClientTooOld, store } = setup({ fetch });
    await auth.load();
    const response = await auth.fetch(post());
    expect(response.status).toBe(426);
    expect(onClientTooOld).toHaveBeenCalledTimes(1);
    expect(store.raw()).not.toBeNull();
  });
});

describe("RF-NUC-155, RF-NUC-157: envío con credencial que no es un fetch (subida nativa)", () => {
  const send = (server: ReturnType<typeof fakeServer>, token: string) =>
    server.fetch(new Request("https://casa.ejemplo.org/api/v1/x", { method: "POST", headers: { authorization: `Bearer ${token}` } }));

  it("authorized da el token vigente; ante 401 UNAUTHORIZED renueva y repite el envío una vez con el nuevo", async () => {
    const server = fakeServer();
    const reject1 = rejectingAccess1(server);
    const { auth } = setup({ server });
    await auth.load();
    const tokens: string[] = [];
    const response = await auth.authorized(async (token) => {
      tokens.push(token);
      return reject1(new Request("https://casa.ejemplo.org/api/v1/x", { method: "POST", headers: { authorization: `Bearer ${token}` } }));
    });
    expect(response.status).toBe(200);
    expect(tokens).toEqual(["fgd_a_access1", "fgd_a_access2"]);
    expect(server.refreshCalls).toEqual(["fgd_r_refresh1"]);
  });

  it("authorized con DEVICE_REVOKED lo borra todo y devuelve la respuesta", async () => {
    const { auth, server, store, onRevoked } = setup();
    await auth.load();
    server.revoke();
    const response = await auth.authorized((token) => send(server, token));
    expect(response.status).toBe(401);
    expect(store.raw()).toBeNull();
    expect(onRevoked).toHaveBeenCalledTimes(1);
  });
});
