import { describe, expect, it } from "vitest";
import { PAIRING_SHORT_CODE_PATTERN } from "@fogarr/core/kernel";
import {
  accessTokenLookup,
  generateAccessToken,
  generateLongPairingCode,
  generateRefreshToken,
  generateShortPairingCode,
  hashSecret,
  pkceChallengeOf,
  refreshTokenLookup,
  verifyPkce,
} from "./tokens";

describe("secretos de los dispositivos", () => {
  it("RF-NUC-155 (formato y entropía de los tokens): 32 bytes aleatorios en base64url tras el prefijo, distintos en cada llamada, y el hash es su sha256", () => {
    const access = generateAccessToken();
    const refresh = generateRefreshToken();
    expect(access.value).toMatch(/^fgd_a_[A-Za-z0-9_-]{43}$/);
    expect(refresh.value).toMatch(/^fgd_r_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(access.value.slice(6), "base64url")).toHaveLength(32);
    expect(Buffer.from(refresh.value.slice(6), "base64url")).toHaveLength(32);
    expect(access.hash).toBe(hashSecret(access.value));
    expect(access.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(access.hash).not.toContain(access.value.slice(6));
    const many = new Set(Array.from({ length: 200 }, () => generateAccessToken().value));
    expect(many.size).toBe(200);
  });

  it("RF-NUC-155 (un token no vale por otro): cada búsqueda solo admite su prefijo y su forma exacta", () => {
    const access = generateAccessToken();
    const refresh = generateRefreshToken();
    expect(accessTokenLookup(access.value)).toBe(access.hash);
    expect(refreshTokenLookup(refresh.value)).toBe(refresh.hash);
    expect(accessTokenLookup(refresh.value)).toBeNull();
    expect(refreshTokenLookup(access.value)).toBeNull();
    for (const bad of ["", "fgd_a_", "fgd_a_corto", `${access.value}x`, access.value.slice(0, -1), `fgr_${access.value.slice(6)}`, ` ${access.value}`]) {
      expect(accessTokenLookup(bad), bad).toBeNull();
    }
  });

  it("RF-NUC-153, RF-NUC-154 (códigos): el del QR tiene 8 símbolos del alfabeto sin ambigüedades y el de /pair, 256 bits", () => {
    for (let index = 0; index < 200; index += 1) expect(generateShortPairingCode().value).toMatch(PAIRING_SHORT_CODE_PATTERN);
    const long = generateLongPairingCode();
    expect(long.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(long.hash).toBe(hashSecret(long.value));
  });

  it("RF-NUC-153 (PKCE S256): el vector de la RFC 7636 se acepta y cualquier otra cosa se rechaza, también el reto usado como verificador (plain)", () => {
    // RFC 7636, apéndice B.
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    expect(pkceChallengeOf(verifier)).toBe(challenge);
    expect(verifyPkce(challenge, verifier)).toBe(true);
    expect(verifyPkce(challenge, undefined)).toBe(false);
    expect(verifyPkce(challenge, "")).toBe(false);
    expect(verifyPkce(challenge, challenge)).toBe(false);
    expect(verifyPkce(challenge, `${verifier}x`)).toBe(false);
    expect(verifyPkce(challenge, "a".repeat(43))).toBe(false);
    // `plain`: un reto que ES el verificador no se acepta nunca.
    expect(verifyPkce(verifier, verifier)).toBe(false);
    // Un verificador con caracteres fuera de la RFC no llega a compararse.
    expect(verifyPkce(pkceChallengeOf("á".repeat(43)), "á".repeat(43))).toBe(false);
  });
});
