import { describe, expect, it } from "vitest";
import { HOUSEHOLD_STATUSES } from "./roles";
import { makeDescriptor } from "../testing/index";
import { canChangeType, canTransitionStatus, householdPolicy, initialModules, isHouseholdWritable } from "./household-policy";
import { roleAtLeast } from "./roles";

describe("household-policy", () => {
  it("el hogar personal es de un solo miembro y sin invitaciones", () => {
    const policy = householdPolicy("PERSONAL");
    expect(policy.maxActiveMembers).toBe(1);
    expect(policy.allowsInvites).toBe(false);
    expect(policy.allowedModules).toEqual(["expenses", "lists", "pets"]);
  });

  it("solo HOME admite todos los módulos y solo EPHEMERAL admite invitados", () => {
    expect(householdPolicy("HOME").allowedModules).toHaveLength(5);
    expect(householdPolicy("GROUP").allowedModules).toEqual(["expenses", "lists", "pets"]);
    expect(householdPolicy("EPHEMERAL").allowedModules).toEqual(["expenses", "lists"]);
    expect(householdPolicy("EPHEMERAL").allowsGuests).toBe(true);
    expect(householdPolicy("HOME").allowsGuests).toBe(false);
  });

  it("el único cambio de tipo permitido es GROUP → HOME", () => {
    expect(canChangeType("GROUP", "HOME")).toBe(true);
    expect(canChangeType("HOME", "GROUP")).toBe(false);
  });

  it("ARCHIVED es de solo lectura", () => {
    expect(isHouseholdWritable("ARCHIVED")).toBe(false);
    expect(isHouseholdWritable("SETTLING")).toBe(true);
  });

  it("ordena los roles OWNER > ADMIN > MEMBER > LIMITED > GUEST", () => {
    expect(roleAtLeast("OWNER", "ADMIN")).toBe(true);
    expect(roleAtLeast("LIMITED", "MEMBER")).toBe(false);
    expect(roleAtLeast("GUEST", "GUEST")).toBe(true);
  });

  it("RF-NUC-25 (ACTIVE y ARCHIVED; sin SETTLING ni evento): solo son válidas ACTIVE→SETTLING, ACTIVE→ARCHIVED, SETTLING→ACTIVE, SETTLING→ARCHIVED y ARCHIVED→ACTIVE", () => {
    const valid = new Set(["ACTIVE>SETTLING", "ACTIVE>ARCHIVED", "SETTLING>ACTIVE", "SETTLING>ARCHIVED", "ARCHIVED>ACTIVE"]);
    for (const from of HOUSEHOLD_STATUSES) {
      for (const to of HOUSEHOLD_STATUSES) {
        expect(canTransitionStatus(from, to), `${from}>${to}`).toBe(valid.has(`${from}>${to}`));
      }
    }
  });

  it("RF-NUC-60: un hogar nace con los módulos por defecto de su tipo que el tipo admite y la instancia no ha retirado", () => {
    const all = { PERSONAL: true, HOME: true, GROUP: true, EPHEMERAL: true };
    const types = ["PERSONAL", "HOME", "GROUP", "EPHEMERAL"] as const;
    const descriptors = [
      makeDescriptor("expenses", { defaultEnabled: all, allowedHouseholdTypes: [...types] }),
      makeDescriptor("lists", { defaultEnabled: { PERSONAL: true, HOME: true, GROUP: true }, allowedHouseholdTypes: [...types] }),
      // Permitido en GROUP no es activo en GROUP.
      makeDescriptor("pets", { defaultEnabled: { HOME: true }, allowedHouseholdTypes: ["HOME", "GROUP"] }),
      makeDescriptor("vehicles", { defaultEnabled: {}, allowedHouseholdTypes: ["HOME"] }),
      // Por defecto en GROUP según su descriptor, pero la política del tipo no lo admite.
      makeDescriptor("maintenance", { defaultEnabled: { GROUP: true }, allowedHouseholdTypes: ["HOME", "GROUP"] }),
    ];
    expect(initialModules(descriptors, "HOME", [])).toEqual(["expenses", "lists", "pets"]);
    expect(initialModules(descriptors, "GROUP", [])).toEqual(["expenses", "lists"]);
    expect(initialModules(descriptors, "PERSONAL", [])).toEqual(["expenses", "lists"]);
    expect(initialModules(descriptors, "EPHEMERAL", [])).toEqual(["expenses"]);
    expect(initialModules(descriptors, "HOME", ["lists"])).toEqual(["expenses", "pets"]);
  });
});
