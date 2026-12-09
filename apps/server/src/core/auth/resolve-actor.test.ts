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
  const sessions = (session: WebSession | null) => {
    const calls: Headers[] = [];
    const resolve = createResolveActor({
      getSession: async (headers) => {
        calls.push(headers);
        return session;
      },
    });
    return { resolve, calls };
  };
  const valid: WebSession = { sessionId: "session_1", userId: "user_1", disabled: false, setCookies: [] };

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

  it("con cabecera Authorization la cookie se ignora: dispositivos y claves de API siguen sin aceptarse", async () => {
    const { resolve, calls } = sessions(valid);
    for (const authorization of ["Bearer fgd_a_abc", "Bearer fgr_abc", "Bearer otro", "Basic abc"]) {
      await expect(resolve(request({ authorization, cookie: "fogarr_session=tok.firma" }))).rejects.toBeInstanceOf(
        InvalidCredentialError,
      );
    }
    expect(calls).toHaveLength(0);
  });
});
