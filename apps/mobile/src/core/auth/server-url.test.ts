import { describe, expect, it } from "@jest/globals";
import { isLocalHost, normalizeServerUrl, webUrl } from "./server-url";

describe("RF-NUC-152: normalizeServerUrl", () => {
  it("añade https, quita la barra final y admite subruta", () => {
    expect(normalizeServerUrl(" casa.ejemplo.org/ ")).toEqual({
      ok: true,
      url: "https://casa.ejemplo.org",
      apiUrl: "https://casa.ejemplo.org/api/v1",
      insecureLocal: false,
    });
    expect(normalizeServerUrl("https://ejemplo.org/fogarr/")).toMatchObject({
      url: "https://ejemplo.org/fogarr",
      apiUrl: "https://ejemplo.org/fogarr/api/v1",
    });
    expect(normalizeServerUrl("https://ejemplo.org:8443")).toMatchObject({ url: "https://ejemplo.org:8443" });
  });

  it("solo acepta http hacia redes locales, y lo marca para avisar", () => {
    for (const url of ["http://192.168.1.20:3000", "http://nas.local", "http://localhost:3000", "http://10.0.0.5", "http://casa.home.arpa"]) {
      expect(normalizeServerUrl(url)).toMatchObject({ ok: true, insecureLocal: true });
    }
    expect(normalizeServerUrl("http://casa.ejemplo.org")).toEqual({ ok: false, reason: "insecure" });
    expect(normalizeServerUrl("http://8.8.8.8")).toEqual({ ok: false, reason: "insecure" });
    // Por VPN: la IP del túnel vale con http; el nombre *.ts.net exige https.
    expect(normalizeServerUrl("http://100.101.102.103:3000")).toMatchObject({ ok: true, insecureLocal: true });
    expect(normalizeServerUrl("http://casa.tail1234.ts.net")).toEqual({ ok: false, reason: "insecure" });
    expect(normalizeServerUrl("https://casa.tail1234.ts.net")).toMatchObject({ ok: true, insecureLocal: false });
  });

  it("rechaza direcciones no válidas, otros esquemas y credenciales en la URL", () => {
    expect(normalizeServerUrl("")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeServerUrl("ftp://ejemplo.org")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeServerUrl("https://usuario:clave@ejemplo.org")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeServerUrl("https://")).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("isLocalHost", () => {
  it("reconoce los rangos privados y descarta los públicos", () => {
    expect(isLocalHost("172.16.0.1")).toBe(true);
    expect(isLocalHost("172.32.0.1")).toBe(false);
    // VPN de malla (Tailscale): rango 100.64.0.0/10, y solo ese trozo de 100.0.0.0/8.
    expect(isLocalHost("100.64.0.1")).toBe(true);
    expect(isLocalHost("100.101.102.103")).toBe(true);
    expect(isLocalHost("100.127.255.254")).toBe(true);
    expect(isLocalHost("100.63.0.1")).toBe(false);
    expect(isLocalHost("100.128.0.1")).toBe(false);
    expect(isLocalHost("casa.tail1234.ts.net")).toBe(false);
    expect(isLocalHost("[fd12:3456::1]")).toBe(true);
    expect(isLocalHost("fe80::1")).toBe(true);
    expect(isLocalHost("ejemplo.org")).toBe(false);
  });
});

describe("RF-NUC-159: «Abrir en la web»", () => {
  it("abre la misma ruta en la web del servidor emparejado", () => {
    expect(webUrl("https://casa.ejemplo.org", "/h/abc123/lists")).toBe("https://casa.ejemplo.org/h/abc123/lists");
    expect(webUrl("https://ejemplo.org/fogarr/", "/account")).toBe("https://ejemplo.org/fogarr/account");
  });

  it("una ruta extraña se sustituye por la raíz: nunca lleva a otro sitio ni lleva parámetros", () => {
    for (const path of ["//malo.example/x", "/h/x?token=1", "/h/x#f", "/../admin", "javascript:alert(1)", "", "h/x", "/h/ x"]) {
      expect(webUrl("https://casa.ejemplo.org", path)).toBe("https://casa.ejemplo.org/");
    }
  });
});
