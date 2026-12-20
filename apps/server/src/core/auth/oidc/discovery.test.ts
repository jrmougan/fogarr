import { describe, expect, it } from "vitest";
import { discoveryUrlOf, parseDiscovery } from "./discovery";
import { SsoUnavailableError } from "./types";

const ISSUER = "https://id.ejemplo.test/app/";
const document = (changes: Record<string, unknown> = {}) => ({
  issuer: ISSUER,
  authorization_endpoint: "https://id.ejemplo.test/authorize",
  token_endpoint: "https://id.ejemplo.test/token",
  jwks_uri: "https://claves.ejemplo.test/jwks",
  userinfo_endpoint: "https://id.ejemplo.test/userinfo",
  id_token_signing_alg_values_supported: ["RS256"],
  ...changes,
});

describe("descubrimiento del proveedor de SSO", () => {
  it("RF-NUC-16 (descubrimiento): la barra final del emisor se quita solo para construir la dirección", () => {
    expect(discoveryUrlOf(ISSUER)).toBe("https://id.ejemplo.test/app/.well-known/openid-configuration");
    expect(discoveryUrlOf("https://id.ejemplo.test")).toBe("https://id.ejemplo.test/.well-known/openid-configuration");
  });

  it("RF-NUC-16 (descubrimiento): el emisor se compara exacto, sin normalizar", () => {
    expect(parseDiscovery(document(), ISSUER).tokenEndpoint).toBe("https://id.ejemplo.test/token");
    for (const issuer of ["https://id.ejemplo.test/app", "https://ID.ejemplo.test/app/", "https://otro.test/"]) {
      expect(() => parseDiscovery(document({ issuer }), ISSUER)).toThrow(SsoUnavailableError);
    }
  });

  it("RF-NUC-16 (descubrimiento): con un emisor https, ninguna dirección puede ser http ni llevar credenciales", () => {
    for (const name of ["authorization_endpoint", "token_endpoint", "jwks_uri", "userinfo_endpoint"]) {
      for (const url of ["http://id.ejemplo.test/x", "https://u:p@id.ejemplo.test/x", "javascript:alert(1)", "/relativa"]) {
        expect(() => parseDiscovery(document({ [name]: url }), ISSUER), `${name} ${url}`).toThrow(new RegExp(name));
      }
    }
    const local = "http://127.0.0.1:9000";
    expect(parseDiscovery(document({ issuer: local, token_endpoint: `${local}/token` }), local).tokenEndpoint).toBe(`${local}/token`);
  });

  it("RF-NUC-16 (firma): solo quedan algoritmos asimétricos; sin ninguno no hay SSO", () => {
    expect(parseDiscovery(document({ id_token_signing_alg_values_supported: ["HS256", "none", "ES256", "RS256"] }), ISSUER).algorithms).toEqual(["ES256", "RS256"]);
    for (const algorithms of [["none"], ["HS256", "HS512"], [], undefined]) {
      expect(() => parseDiscovery(document({ id_token_signing_alg_values_supported: algorithms }), ISSUER)).toThrow(SsoUnavailableError);
    }
  });

  it("RF-NUC-16 (canje): usa la autenticación de cliente que anuncia el proveedor", () => {
    const method = (methods?: string[]) => parseDiscovery(document({ token_endpoint_auth_methods_supported: methods }), ISSUER).tokenAuthMethod;
    expect(method()).toBe("basic");
    expect(method(["client_secret_post", "client_secret_basic"])).toBe("basic");
    expect(method(["client_secret_post"])).toBe("post");
    expect(() => method(["private_key_jwt"])).toThrow(SsoUnavailableError);
  });

  it("los motivos no citan el contenido del documento", () => {
    try {
      parseDiscovery(document({ issuer: "https://secreto.test" }), ISSUER);
      expect.unreachable("debería haber lanzado");
    } catch (error) {
      expect((error as Error).message).not.toContain("secreto");
    }
    expect(() => parseDiscovery("<html>", ISSUER)).toThrow(SsoUnavailableError);
  });
});
