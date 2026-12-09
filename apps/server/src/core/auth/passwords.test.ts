import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";
import { createPasswordVerifier, hashPassword, isLegacyBcryptHash } from "./passwords";

describe("contraseñas", () => {
  const make = () => {
    const upgrades: Array<{ oldHash: string; newHash: string }> = [];
    const errors: unknown[] = [];
    const verify = createPasswordVerifier({
      upgradeLegacyHash: async (oldHash, newHash) => void upgrades.push({ oldHash, newHash }),
      onUpgradeError: (error) => void errors.push(error),
    });
    return { verify, upgrades, errors };
  };

  it("las nuevas se guardan con scrypt y se verifican", async () => {
    const hash = await hashPassword("una contraseña larga");
    expect(isLegacyBcryptHash(hash)).toBe(false);
    expect(hash).not.toContain("una contraseña larga");
    const { verify, upgrades } = make();
    expect(await verify({ hash, password: "una contraseña larga" })).toBe(true);
    expect(await verify({ hash, password: "otra contraseña" })).toBe(false);
    expect(upgrades).toEqual([]);
  });

  it("un hash bcrypt heredado de killbill se verifica y, al acertar, se re-hashea a scrypt", async () => {
    const legacy = await bcrypt.hash("heredada-de-killbill", 4);
    expect(isLegacyBcryptHash(legacy)).toBe(true);
    const { verify, upgrades } = make();
    expect(await verify({ hash: legacy, password: "no es esta" })).toBe(false);
    expect(upgrades).toEqual([]);
    expect(await verify({ hash: legacy, password: "heredada-de-killbill" })).toBe(true);
    expect(upgrades).toHaveLength(1);
    expect(upgrades[0]?.oldHash).toBe(legacy);
    const upgraded = upgrades[0]?.newHash ?? "";
    expect(isLegacyBcryptHash(upgraded)).toBe(false);
    expect(await verify({ hash: upgraded, password: "heredada-de-killbill" })).toBe(true);
  });

  it("si el re-hash falla, el inicio de sesión sigue siendo válido", async () => {
    const legacy = await bcrypt.hash("heredada-de-killbill", 4);
    const errors: unknown[] = [];
    const verify = createPasswordVerifier({
      upgradeLegacyHash: async () => {
        throw new Error("sin base de datos");
      },
      onUpgradeError: (error) => void errors.push(error),
    });
    expect(await verify({ hash: legacy, password: "heredada-de-killbill" })).toBe(true);
    expect(errors).toHaveLength(1);
  });

  it("un hash mal formado es una contraseña incorrecta, no un error", async () => {
    const { verify } = make();
    expect(await verify({ hash: "no-es-un-hash", password: "x" })).toBe(false);
    expect(await verify({ hash: "$2b$10$roto", password: "x" })).toBe(false);
  });
});
