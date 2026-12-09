import { describe, expect, it } from "vitest";
import {
  buildPairQrContent,
  buildPairReturnUrl,
  formatPairingCode,
  normalizePairingCode,
  PAIR_RETURN_TARGET,
  PAIRING_CODE_ALPHABET,
  parseDevicePlatform,
} from "./device-policy";

describe("reglas del emparejamiento de dispositivos", () => {
  it("RF-NUC-154 (código sin ambigüedades): el alfabeto no tiene 0, O, 1, I, L ni U, ni símbolos repetidos", () => {
    expect(PAIRING_CODE_ALPHABET).toHaveLength(30);
    expect(new Set(PAIRING_CODE_ALPHABET).size).toBe(30);
    for (const symbol of "0O1ILU") expect(PAIRING_CODE_ALPHABET).not.toContain(symbol);
  });

  it("RF-NUC-154 (código tecleado a mano): admite minúsculas, espacios y guiones, y rechaza lo que no es un código", () => {
    expect(normalizePairingCode(" abcd-2345 ")).toBe("ABCD2345");
    expect(normalizePairingCode("ABCD 2345")).toBe("ABCD2345");
    expect(formatPairingCode("ABCD2345")).toBe("ABCD-2345");
    const long = "a".repeat(43);
    expect(normalizePairingCode(long)).toBe(long);
    expect(formatPairingCode(long)).toBe(long);
    for (const bad of ["", "ABCD234", "ABCD23456", "ABCD234O", "ABCD2341", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}/`]) {
      expect(normalizePairingCode(bad), bad).toBeNull();
    }
  });

  it("RF-NUC-153 (destino fijo): el retorno es siempre fogarr://pair y lo que llega de fuera va codificado en la consulta", () => {
    const hostile = ["x&code=otro", "https://malo.example/", "//malo.example", "x#y", "x y", "javascript:alert(1)", "fogarr://otra?x=1"];
    for (const state of hostile) {
      for (const code of ["ABCD2345", ...hostile]) {
        const url = buildPairReturnUrl(code, state);
        // Esquema y destino fijos; después, solo dos parámetros sin caracteres que abran otro
        // parámetro, otro destino o un fragmento.
        const match = /^fogarr:\/\/pair\?code=([A-Za-z0-9._~%!'()*-]*)&state=([A-Za-z0-9._~%!'()*-]*)$/.exec(url);
        expect(match, url).not.toBeNull();
        expect(url.startsWith(`${PAIR_RETURN_TARGET}?`)).toBe(true);
        expect(decodeURIComponent(match?.[1] ?? "")).toBe(code);
        expect(decodeURIComponent(match?.[2] ?? "")).toBe(state);
      }
    }
  });

  it("RF-NUC-154 (contenido del QR): fogarr://pair con la dirección del servidor sin barra final y el código", () => {
    const content = buildPairQrContent("https://casa.ejemplo.org/fogarr/", "ABCD2345");
    expect(content).toBe("fogarr://pair?server=https%3A%2F%2Fcasa.ejemplo.org%2Ffogarr&code=ABCD2345");
  });

  it("la plataforma de la URL se lee en cualquier caja y solo admite las dos conocidas", () => {
    expect(parseDevicePlatform("ios")).toBe("IOS");
    expect(parseDevicePlatform("Android")).toBe("ANDROID");
    expect(parseDevicePlatform("windows")).toBeNull();
  });
});
