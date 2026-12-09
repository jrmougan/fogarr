import { describe, expect, it } from "vitest";
import {
  API_KEY_DEFAULT_EXPIRY_DAYS,
  API_KEY_EXPIRY_DAYS,
  API_KEY_PATTERN,
  apiKeyDisplayPrefix,
  apiKeyExpiresAt,
  isApiKeyExpired,
} from "./api-key-policy";

describe("claves de API: reglas puras", () => {
  const now = new Date("2026-12-09T10:00:00.000Z");

  it("RF-NUC-140 (caducidad): solo 30, 90 o 365 días, y 90 por defecto", () => {
    expect([...API_KEY_EXPIRY_DAYS]).toEqual([30, 90, 365]);
    expect(API_KEY_DEFAULT_EXPIRY_DAYS).toBe(90);
    expect(apiKeyExpiresAt(now).toISOString()).toBe("2027-03-09T10:00:00.000Z");
    expect(apiKeyExpiresAt(now, 30).toISOString()).toBe("2027-01-08T10:00:00.000Z");
    expect(apiKeyExpiresAt(now, 365).toISOString()).toBe("2027-12-09T10:00:00.000Z");
  });

  it("una clave caduca en su instante exacto, no después", () => {
    const expiresAt = apiKeyExpiresAt(now, 30);
    expect(isApiKeyExpired(expiresAt, new Date(expiresAt.getTime() - 1))).toBe(false);
    expect(isApiKeyExpired(expiresAt, expiresAt)).toBe(true);
  });

  it("RF-NUC-140 (prefijo): lo que se enseña de una clave son `fgr_` y cuatro caracteres, y eso no tiene forma de clave", () => {
    const key = `fgr_${"aB3_".repeat(10)}xyz`;
    expect(key).toMatch(API_KEY_PATTERN);
    expect(apiKeyDisplayPrefix(key)).toBe("fgr_aB3_");
    expect(apiKeyDisplayPrefix(key)).not.toMatch(API_KEY_PATTERN);
    expect("fgr_corta").not.toMatch(API_KEY_PATTERN);
    expect(`fgd_a_${"a".repeat(43)}`).not.toMatch(API_KEY_PATTERN);
    expect(`fgr_${"a".repeat(42)}=`).not.toMatch(API_KEY_PATTERN);
  });
});
