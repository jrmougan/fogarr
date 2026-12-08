import { describe, expect, it } from "vitest";
import { InvalidCredentialError, readCredential, resolveActor } from "./resolve-actor";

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
  it("una petición sin credenciales es anónima", async () => {
    await expect(resolveActor(request({}))).resolves.toBeNull();
  });

  it("rechaza toda credencial mientras la autenticación está pendiente", async () => {
    await expect(resolveActor(request({ authorization: "Bearer fgd_a_abc" }))).rejects.toBeInstanceOf(
      InvalidCredentialError,
    );
    await expect(resolveActor(request({ cookie: "fogarr_session=s" }))).rejects.toBeInstanceOf(
      InvalidCredentialError,
    );
  });
});
