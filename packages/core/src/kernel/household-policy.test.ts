import { describe, expect, it } from "vitest";
import { canChangeType, householdPolicy, isHouseholdWritable } from "./household-policy";
import { roleAtLeast } from "./roles";

describe("household-policy", () => {
  it("el hogar personal es de un solo miembro y sin invitaciones", () => {
    const policy = householdPolicy("PERSONAL");
    expect(policy.maxActiveMembers).toBe(1);
    expect(policy.allowsInvites).toBe(false);
    expect(policy.allowedModules).toEqual(["expenses", "lists"]);
  });

  it("solo HOME admite todos los módulos y solo EPHEMERAL admite invitados", () => {
    expect(householdPolicy("HOME").allowedModules).toHaveLength(5);
    expect(householdPolicy("GROUP").allowedModules).toEqual(["expenses", "lists"]);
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
});
