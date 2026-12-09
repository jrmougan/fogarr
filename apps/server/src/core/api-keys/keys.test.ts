import { describe, expect, it } from "vitest";
import { API_KEY_PATTERN } from "@fogarr/core/kernel";
import { apiKeyLookup, generateApiKey, hashApiKey, sameHash } from "./keys";

describe("claves de API: generación y hash", () => {
  it("RF-NUC-140 (formato): una clave es `fgr_` más 256 bits aleatorios, nunca se repite y su hash es el sha256 de la clave entera", () => {
    const keys = Array.from({ length: 200 }, () => generateApiKey());
    for (const key of keys) {
      expect(key.value).toMatch(API_KEY_PATTERN);
      expect(key.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(key.hash).toBe(hashApiKey(key.value));
      expect(key.hash).not.toContain(key.value.slice(4));
      expect(key.prefix).toBe(key.value.slice(0, 8));
    }
    expect(new Set(keys.map((key) => key.value)).size).toBe(200);
    expect(new Set(keys.map((key) => key.hash)).size).toBe(200);
  });

  it("RF-NUC-140 (búsqueda): lo que no tiene forma de clave no llega a la base de datos", () => {
    const { value, hash } = generateApiKey();
    expect(apiKeyLookup(value)).toBe(hash);
    for (const malformed of ["", "fgr_", "fgr_corta", value.slice(0, -1), `${value}a`, value.replace("fgr_", "fgd_a_"), ` ${value}`, value.toUpperCase().replace("FGR_", "fgr_").slice(0, 46) + "!"]) {
      expect(apiKeyLookup(malformed), malformed).toBeNull();
    }
  });

  it("RNF-NUC-02 (comparación en tiempo constante): compara hashes de igual longitud y rechaza los de distinta", () => {
    const { hash } = generateApiKey();
    expect(sameHash(hash, hash)).toBe(true);
    expect(sameHash(hash, generateApiKey().hash)).toBe(false);
    expect(sameHash(hash, hash.slice(1))).toBe(false);
  });
});
