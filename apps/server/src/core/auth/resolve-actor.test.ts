import { describe, expect, it } from "vitest";
import { createResolveActor, InvalidCredentialError, readCredential, type WebSession } from "./resolve-actor";

const request = (headers: Record<string, string>) => new Request("https://casa.test/api/v1/meta", { headers });

describe("readCredential", () => {
  it("distingue dispositivo, clave de API y sesión", () => {
    expect(readCredential(request({ authorization: "Bearer fgd_a_abc" }))).toEqual({ kind: "device", token: "fgd_a_abc" });
    expect(readCredential(request({ authorization: "Bearer fgr_abc" }))).toEqual({ kind: "apiKey", token: "fgr_abc" });
    expect(readCredential(request({ cookie: "otra=1; fogarr_session=s3s=; x=2" }))).toEqual({
      kind: "session",
      token: "s3s=",
    });
    expect(readCredential(request({}))).toEqual({ kind: "none" });
  });

  it("reconoce la cookie con el prefijo `__Secure-` de las instalaciones con HTTPS", () => {
    expect(readCredential(request({ cookie: "__Secure-fogarr_session=abc.def" }))).toEqual({ kind: "session", token: "abc.def" });
    expect(readCredential(request({ cookie: "xfogarr_session=abc" })).kind).toBe("none");
  });

  it("si hay cabecera Authorization, la cookie se ignora", () => {
    expect(readCredential(request({ authorization: "Bearer fgr_abc", cookie: "fogarr_session=s" })).kind).toBe("apiKey");
    expect(readCredential(request({ authorization: "Bearer otro", cookie: "fogarr_session=s" })).kind).toBe("invalid");
    expect(readCredential(request({ authorization: "Basic abc" })).kind).toBe("invalid");
  });

  it("un token de refresco no sirve como credencial de acceso", () => {
    expect(readCredential(request({ authorization: "Bearer fgd_r_abc" })).kind).toBe("invalid");
  });
});

describe("resolveActor", () => {
  type DeviceResult = { ok: true; userId: string; deviceId: string } | { ok: false; reason: "invalid" | "revoked" };
  type ApiKeyResult = { ok: true; userId: string; apiKeyId: string; householdId: string | null; readOnly: boolean } | { ok: false };
  const sessions = (
    session: WebSession | null,
    device: DeviceResult = { ok: false, reason: "invalid" },
    failuresAllowed = Number.POSITIVE_INFINITY,
    apiKey: ApiKeyResult = { ok: false },
    keyRequestsAllowed = Number.POSITIVE_INFINITY,
  ) => {
    const keyRequests: string[] = [];
    const calls: Headers[] = [];
    const deviceCalls: { token: string; clientIp: string | null }[] = [];
    const apiKeyCalls: { token: string; clientIp: string | null }[] = [];
    const failures: (string | null)[] = [];
    const resolve = createResolveActor({
      getSession: async (headers) => {
        calls.push(headers);
        return session;
      },
      resolveDevice: async (token, clientIp) => {
        deviceCalls.push({ token, clientIp });
        return device;
      },
      resolveApiKey: async (token, clientIp) => {
        apiKeyCalls.push({ token, clientIp });
        return apiKey;
      },
      countApiKeyRequest: async (apiKeyId) => {
        keyRequests.push(apiKeyId);
        return keyRequests.length <= keyRequestsAllowed ? { allowed: true, retryAfterSeconds: 0 } : { allowed: false, retryAfterSeconds: 17 };
      },
      countBearerFailure: async (clientIp) => {
        failures.push(clientIp);
        return failures.length <= failuresAllowed ? { allowed: true, retryAfterSeconds: 0 } : { allowed: false, retryAfterSeconds: 42 };
      },
    });
    return { resolve, calls, deviceCalls, apiKeyCalls, failures };
  };
  const valid: WebSession = { sessionId: "session_1", userId: "user_1", disabled: false, setCookies: [] };

  it("RF-NUC-148: una clave válida gasta su cupo por clave; agotado, 429 con la espera y sin contar como fallo de Bearer", async () => {
    const { resolve, failures } = sessions(null, undefined, undefined, { ok: true, userId: "user_1", apiKeyId: "key_1", householdId: null, readOnly: false }, 1);
    await expect(resolve(request({ authorization: "Bearer fgr_abc" }))).resolves.toMatchObject({ kind: "api", userId: "user_1" });
    await expect(resolve(request({ authorization: "Bearer fgr_abc" }))).rejects.toMatchObject({ reason: "rate-limited", retryAfterSeconds: 17 });
    expect(failures).toHaveLength(0);
  });

  it("una petición sin credenciales es anónima y no consulta ninguna sesión", async () => {
    const { resolve, calls } = sessions(valid);
    await expect(resolve(request({}))).resolves.toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("una cookie de sesión válida resuelve al usuario", async () => {
    const { resolve } = sessions(valid);
    await expect(resolve(request({ cookie: "fogarr_session=tok.firma" }))).resolves.toEqual({
      kind: "user",
      userId: "user_1",
      deviceId: null,
    });
  });

  it("una cookie que no corresponde a ninguna sesión viva (cerrada, caducada, manipulada) se rechaza", async () => {
    const { resolve } = sessions(null);
    await expect(resolve(request({ cookie: "fogarr_session=tok.firma" }))).rejects.toBeInstanceOf(InvalidCredentialError);
  });

  it("la sesión de una cuenta desactivada no autentica", async () => {
    const { resolve } = sessions({ ...valid, disabled: true });
    await expect(resolve(request({ cookie: "fogarr_session=tok.firma" }))).rejects.toBeInstanceOf(InvalidCredentialError);
  });

  it("si la sesión se renueva, la cookie nueva sale en la respuesta", async () => {
    const { resolve } = sessions({ ...valid, setCookies: ["fogarr_session=nuevo; Path=/; HttpOnly"] });
    const headers = new Headers();
    await resolve(request({ cookie: "fogarr_session=tok.firma" }), headers);
    expect(headers.getSetCookie()).toEqual(["fogarr_session=nuevo; Path=/; HttpOnly"]);
  });

  it("RF-NUC-155 (resolveActor): con cabecera Authorization la cookie se ignora; un Bearer que no vale nunca cae a la sesión", async () => {
    const { resolve, calls, deviceCalls, apiKeyCalls, failures } = sessions(valid);
    for (const authorization of ["Bearer fgd_a_abc", "Bearer fgr_abc", "Bearer otro", "Basic abc", "Bearer fgd_r_abc", "Bearer"]) {
      await expect(resolve(request({ authorization, cookie: "fogarr_session=tok.firma" }), undefined, "10.0.0.1")).rejects.toMatchObject({
        name: "InvalidCredentialError",
        reason: "invalid",
      });
    }
    expect(calls).toHaveLength(0);
    // Solo el token con prefijo de acceso de dispositivo llega a consultarse como dispositivo,
    // y solo el que empieza por `fgr_`, como clave de API.
    expect(deviceCalls).toEqual([{ token: "fgd_a_abc", clientIp: "10.0.0.1" }]);
    expect(apiKeyCalls).toEqual([{ token: "fgr_abc", clientIp: "10.0.0.1" }]);
    // Todos los fallos cuentan para el límite por IP.
    expect(failures).toHaveLength(6);
  });

  it("RF-NUC-155 (resolveActor): un token de acceso válido resuelve al usuario con su deviceId, sin mirar la cookie de otra persona", async () => {
    const { resolve, calls, failures } = sessions({ ...valid, userId: "otra_persona" }, { ok: true, userId: "user_1", deviceId: "device_1" });
    await expect(resolve(request({ authorization: "Bearer fgd_a_abc", cookie: "fogarr_session=tok.firma" }))).resolves.toEqual({
      kind: "user",
      userId: "user_1",
      deviceId: "device_1",
    });
    expect(calls).toHaveLength(0);
    expect(failures).toHaveLength(0);
  });

  it("RF-NUC-140 (resolveActor): una clave de API válida resuelve a un actor `api` con el usuario de la clave, su identificador y su hogar, sin `deviceId` y sin mirar la cookie de otra persona", async () => {
    const key = { ok: true, userId: "user_1", apiKeyId: "key_1", householdId: "house_1", readOnly: true } as const;
    const { resolve, calls, deviceCalls, failures } = sessions({ ...valid, userId: "otra_persona" }, undefined, undefined, key);
    await expect(resolve(request({ authorization: "Bearer fgr_abc", cookie: "fogarr_session=tok.firma" }), undefined, "10.0.0.2")).resolves.toEqual({
      kind: "api",
      userId: "user_1",
      deviceId: null,
      apiKey: { id: "key_1", householdId: "house_1", readOnly: true },
    });
    expect(calls).toHaveLength(0);
    expect(deviceCalls).toHaveLength(0);
    expect(failures).toHaveLength(0);
  });

  it("RF-NUC-140 (resolveActor): una clave que no vale es un 401 corriente (nunca `revoked`), no cae a la cookie y cuenta para el límite por IP", async () => {
    const { resolve, calls, failures } = sessions(valid, undefined, 1);
    await expect(resolve(request({ authorization: "Bearer fgr_abc", cookie: "fogarr_session=tok.firma" }), undefined, "10.0.0.3")).rejects.toMatchObject({ reason: "invalid" });
    await expect(resolve(request({ authorization: "Bearer fgr_abc" }), undefined, "10.0.0.3")).rejects.toMatchObject({ reason: "rate-limited", retryAfterSeconds: 42 });
    expect(calls).toHaveLength(0);
    expect(failures).toEqual(["10.0.0.3", "10.0.0.3"]);
  });

  it("RF-NUC-157 (servidor): un dispositivo revocado se distingue de una credencial que no vale", async () => {
    const { resolve } = sessions(valid, { ok: false, reason: "revoked" });
    await expect(resolve(request({ authorization: "Bearer fgd_a_abc" }))).rejects.toMatchObject({ reason: "revoked" });
  });

  it("RNF-NUC-02 (límite de Bearer fallidos): agotado el cupo de la IP, el fallo pasa a ser `rate-limited` con su espera", async () => {
    const { resolve } = sessions(valid, { ok: false, reason: "invalid" }, 2);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(resolve(request({ authorization: "Bearer fgd_a_abc" }))).rejects.toMatchObject({ reason: "invalid" });
    }
    await expect(resolve(request({ authorization: "Bearer fgd_a_abc" }))).rejects.toMatchObject({ reason: "rate-limited", retryAfterSeconds: 42 });
    await expect(resolve(request({ authorization: "Bearer cualquiera" }))).rejects.toMatchObject({ reason: "rate-limited" });
  });
});
