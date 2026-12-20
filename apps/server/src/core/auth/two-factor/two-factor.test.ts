import { describe, expect, it } from "vitest";
import { createTwoFactorCrypto } from "./crypto";
import { secondStepUrl, twoFactorPlugins } from "./plugins";
import { parseRecoveryCodeHashes } from "./recovery-codes";
import { matchTotpStep, totpCodeAt, totpSecretBase32, totpStepAt } from "./totp";

const crypto = createTwoFactorCrypto({ secret: "unit-0123456789abcdef0123456789abcdef", recoveryCodeKey: "clave-de-codigos" });

describe("TOTP", () => {
  // RFC 6238, apéndice B (SHA-1, últimas 6 cifras) y su secreto en base32.
  const RFC_SECRET = "12345678901234567890";

  it("RF-NUC-15 (TOTP): los códigos son los de la RFC 6238 y el base32 el de la RFC 4648", () => {
    const at = (seconds: number) => totpCodeAt(RFC_SECRET, totpStepAt(new Date(seconds * 1000)));
    expect([59, 1111111109, 1234567890, 2000000000].map(at)).toEqual(["287082", "081804", "005924", "279037"]);
    expect(totpSecretBase32(RFC_SECRET)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(["f", "fo", "foo", "foob", "fooba"].map(totpSecretBase32)).toEqual(["MY", "MZXQ", "MZXW6", "MZXW6YQ", "MZXW6YTB"]);
  });

  it("RF-NUC-15 (TOTP): se admite un intervalo de margen a cada lado, con espacios o guiones, y se dice cuál es", () => {
    const now = new Date(1234567890_000);
    const step = totpStepAt(now);
    for (const offset of [-1, 0, 1]) expect(matchTotpStep(RFC_SECRET, totpCodeAt(RFC_SECRET, step + offset), now)).toBe(step + offset);
    for (const offset of [-2, 2]) expect(matchTotpStep(RFC_SECRET, totpCodeAt(RFC_SECRET, step + offset), now)).toBeNull();
    expect(matchTotpStep(RFC_SECRET, " 005-9 24 ", now)).toBe(step);
    for (const bad of ["", "-", "5924", "0059240", "００５９２４", "abcdef"]) expect(matchTotpStep(RFC_SECRET, bad, now)).toBeNull();
  });

  it("RF-NUC-15 (secreto): es aleatorio, de 160 bits, se cifra y el otpauth lleva emisor, cuenta y el mismo base32", async () => {
    const first = crypto.newSecret("ana+casa@fogarr.test");
    expect(first.secret).toMatch(/^[A-Za-z0-9_-]{27}$/);
    expect(crypto.newSecret("x").secret).not.toBe(first.secret);
    const uri = new URL(first.otpauthUri);
    expect(uri.protocol).toBe("otpauth:");
    expect(first.otpauthUri).toContain("otpauth://totp/fogarr:ana%2Bcasa%40fogarr.test?");
    expect(Object.fromEntries(uri.searchParams)).toEqual({ secret: first.base32, issuer: "fogarr", digits: "6", period: "30" });
    const encrypted = await crypto.encryptSecret(first.secret);
    expect(encrypted).not.toContain(first.secret);
    expect(await crypto.decryptSecret(encrypted)).toBe(first.secret);
  });
});

describe("códigos de recuperación", () => {
  it("RF-NUC-15 (códigos de recuperación): 10 distintos del alfabeto sin ambigüedades; solo se guardan hashes ligados al usuario", () => {
    const { codes, stored } = crypto.newRecoveryCodes("ana");
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^(?:[A-HJKMNP-TV-Z2-9]{4}-){3}[A-HJKMNP-TV-Z2-9]{4}$/);
      expect(stored).not.toContain(code);
      expect(stored).not.toContain(code.replaceAll("-", ""));
      const loose = ` ${code.replaceAll("-", " ").toLowerCase()} `;
      expect(crypto.readRecoveryCodes(stored)).toContain(crypto.hashRecoveryCode("ana", loose));
      expect(crypto.readRecoveryCodes(stored)).not.toContain(crypto.hashRecoveryCode("luis", code));
    }
  });

  it("RF-NUC-15 (códigos de recuperación): el almacén del plugin rechaza todo lo que no sea una lista de hashes, sin decir qué era", async () => {
    const { codes, stored } = crypto.newRecoveryCodes("ana");
    const options = twoFactorPlugins(crypto)[0]?.options as { backupCodeOptions: { storeBackupCodes: { encrypt(json: string): Promise<string> } } };
    const { encrypt } = options.backupCodeOptions.storeBackupCodes;
    expect(await encrypt(stored)).toBe(stored);
    const error = await encrypt(JSON.stringify(codes)).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain(codes[0]);
    for (const bad of ["", "{}", "null", "[1]", '["rc1_corto"]']) expect(() => parseRecoveryCodeHashes(bad)).toThrow();
    expect(parseRecoveryCodeHashes("[]")).toEqual([]);
  });
});

describe("destino del segundo paso", () => {
  it("RF-NUC-15 (tras el SSO): vuelve a /login con la ruta interna a la que iba, nunca con una de otro origen", () => {
    const url = (location: string | null) => secondStepUrl("https://casa.test", location);
    expect(url("https://casa.test/h/1/lists?x=1#y")).toBe("https://casa.test/login?twoFactor=1&redirect=%2Fh%2F1%2Flists%3Fx%3D1%23y");
    for (const location of [null, "https://casa.test/", "https://otra.test/h/1", "//otra.test/h/1", "https://casa.test/login"]) {
      expect(url(location)).toBe("https://casa.test/login?twoFactor=1");
    }
  });
});
