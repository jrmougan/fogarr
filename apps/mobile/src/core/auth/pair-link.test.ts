import { describe, expect, it } from "@jest/globals";
import { buildPairQrContent, buildPairReturnUrl } from "@fogarr/core/kernel";
import { buildPairPageUrl, isPairLink, parsePairLink } from "./pair-link";

const STATE = "s".repeat(43);
const LONG_CODE = "c".repeat(43);

describe("RF-NUC-153: vuelta del flujo A (fogarr://pair?code=…&state=…)", () => {
  it("entiende lo que construye la web", () => {
    expect(parsePairLink(buildPairReturnUrl(LONG_CODE, STATE))).toEqual({ kind: "return", code: LONG_CODE, state: STATE });
  });

  it("rechaza parámetros que sobran, que faltan o repetidos", () => {
    expect(parsePairLink(`fogarr://pair?code=${LONG_CODE}`)).toBeNull();
    expect(parsePairLink(`fogarr://pair?state=${STATE}`)).toBeNull();
    expect(parsePairLink(`fogarr://pair?code=${LONG_CODE}&state=${STATE}&state=${STATE}`)).toBeNull();
    expect(parsePairLink(`fogarr://pair?code=${LONG_CODE}&state=${STATE}&extra=1`)).toBeNull();
  });

  it("no deja que la vuelta cambie el servidor: con `server` no es una vuelta válida", () => {
    expect(parsePairLink(`fogarr://pair?code=${LONG_CODE}&state=${STATE}&server=https%3A%2F%2Fmalo.example`)).toBeNull();
  });

  it("solo acepta el destino fijo, sin fragmento ni otro esquema o ruta", () => {
    expect(parsePairLink(`fogarrx://pair?code=${LONG_CODE}&state=${STATE}`)).toBeNull();
    expect(parsePairLink(`fogarr://pairing?code=${LONG_CODE}&state=${STATE}`)).toBeNull();
    expect(parsePairLink(`https://pair?code=${LONG_CODE}&state=${STATE}`)).toBeNull();
    expect(parsePairLink(`fogarr://pair?code=${LONG_CODE}&state=${STATE}#x`)).toBeNull();
    expect(parsePairLink(`fogarr://pair?code=${LONG_CODE}&state=corto`)).toBeNull();
    expect(parsePairLink(`fogarr://pair?code=%E0%A4%A&state=${STATE}`)).toBeNull();
    expect(parsePairLink(`fogarr://pair?code=${"c".repeat(3000)}&state=${STATE}`)).toBeNull();
  });
});

describe("RF-NUC-154: contenido del QR (fogarr://pair?server=…&code=…)", () => {
  it("entiende lo que dibuja la web y normaliza el código", () => {
    expect(parsePairLink(buildPairQrContent("https://casa.ejemplo.org/", "ABCD2345"))).toEqual({
      kind: "qr",
      server: "https://casa.ejemplo.org",
      code: "ABCD2345",
      insecureLocal: false,
    });
    expect(parsePairLink("fogarr://pair?server=https%3A%2F%2Fejemplo.org%2Ffogarr&code=abcd-2345")).toMatchObject({
      server: "https://ejemplo.org/fogarr",
      code: "ABCD2345",
    });
  });

  it("aplica al servidor del QR la misma regla que a una dirección escrita: http solo en red local", () => {
    expect(parsePairLink(buildPairQrContent("http://192.168.1.20:3000", "ABCD2345"))).toMatchObject({ insecureLocal: true });
    expect(parsePairLink(buildPairQrContent("http://casa.ejemplo.org", "ABCD2345"))).toBeNull();
    expect(parsePairLink(buildPairQrContent("https://usuario:clave@casa.ejemplo.org", "ABCD2345"))).toBeNull();
    expect(parsePairLink("fogarr://pair?server=javascript%3Aalert(1)&code=ABCD2345")).toBeNull();
    expect(parsePairLink("fogarr://pair?server=casa.ejemplo.org&code=ABCD2345")).toBeNull();
  });

  it("rechaza códigos que no tienen forma de código y QR ajenos", () => {
    expect(parsePairLink(buildPairQrContent("https://casa.ejemplo.org", "ABCD234"))).toBeNull();
    expect(parsePairLink(buildPairQrContent("https://casa.ejemplo.org", "ABCD-23O5"))).toBeNull();
    expect(parsePairLink("https://casa.ejemplo.org")).toBeNull();
    expect(parsePairLink("WIFI:S:casa;T:WPA;P:clave;;")).toBeNull();
  });
});

describe("enlaces de emparejamiento", () => {
  it("reconoce cualquier fogarr://pair aunque no sea válido, para no enrutarlo", () => {
    expect(isPairLink("fogarr://pair")).toBe(true);
    expect(isPairLink("fogarr://pair?x=1")).toBe(true);
    expect(isPairLink("fogarr://h/123")).toBe(false);
  });

  it("RF-NUC-153: la ida a /pair lleva reto, state, nombre y plataforma; nunca el verificador", () => {
    const url = buildPairPageUrl("https://casa.ejemplo.org/", {
      challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      state: STATE,
      deviceName: "Pixel 9 de Ana & cía",
      platform: "ANDROID",
    });
    expect(url).toBe(
      `https://casa.ejemplo.org/pair?challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&state=${STATE}&device=Pixel%209%20de%20Ana%20%26%20c%C3%ADa&platform=android&method=S256`,
    );
    expect(url).not.toContain("verifier");
  });
});
