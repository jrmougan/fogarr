import { describe, expect, it } from "vitest";
import { INVITE_TOKEN_PATTERN } from "@fogarr/core/kernel";
import { generateInviteToken, hashInviteToken, lookupHashOf, sameHash } from "./token";

describe("token de invitación", () => {
  it("RF-NUC-45 (token): son 32 bytes aleatorios en base64url (43 caracteres, 256 bits) y no se repiten", () => {
    const tokens = Array.from({ length: 500 }, () => generateInviteToken());
    for (const { token } of tokens) {
      expect(token).toMatch(INVITE_TOKEN_PATTERN);
      expect(Buffer.from(token, "base64url")).toHaveLength(32);
    }
    expect(new Set(tokens.map((item) => item.token)).size).toBe(500);
    // Todos los valores de un byte aparecen en 16 000 bytes: no hay bits fijos ni alfabeto recortado.
    const seen = new Set(tokens.flatMap(({ token }) => [...Buffer.from(token, "base64url")]));
    expect(seen.size).toBe(256);
  });

  it("RF-NUC-45 (token): se guarda el sha256 en hexadecimal y los 8 primeros caracteres, nunca el token", () => {
    const { token, hash, prefix } = generateInviteToken();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashInviteToken(token));
    expect(hash).not.toContain(token);
    expect(prefix).toBe(token.slice(0, 8));
  });

  it("lo que no tiene forma de token no se busca", () => {
    const { token, hash } = generateInviteToken();
    expect(lookupHashOf(token)).toBe(hash);
    for (const value of ["", "corto", `${token}=`, `${token}A`, token.slice(1), `${token.slice(0, 42)}+`, ` ${token}`]) {
      expect(lookupHashOf(value), JSON.stringify(value)).toBeNull();
    }
  });

  it("RNF-NUC-02 (comparación de tokens): los hashes se comparan en tiempo constante y con longitudes distintas no coinciden", () => {
    const { hash } = generateInviteToken();
    expect(sameHash(hash, hash)).toBe(true);
    expect(sameHash(hash, hashInviteToken("otro"))).toBe(false);
    expect(sameHash(hash, hash.slice(1))).toBe(false);
    expect(sameHash(hash, "")).toBe(false);
  });
});
