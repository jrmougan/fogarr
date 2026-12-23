import { describe, expect, it } from "vitest";
import { canRemoveMember, checkRoleChange, isClaimableMember, type RoleChange } from "./member-policy";
import { MEMBER_ROLES } from "./roles";

const change = (overrides: Partial<RoleChange>): RoleChange => ({
  actorRole: "OWNER",
  self: false,
  targetRole: "MEMBER",
  targetHasAccount: true,
  newRole: "LIMITED",
  ...overrides,
});

describe("checkRoleChange", () => {
  it("RF-NUC-34 (reglas de rol; sin evento): un ADMIN solo mueve roles entre MEMBER y LIMITED", () => {
    expect(checkRoleChange(change({ actorRole: "ADMIN", targetRole: "MEMBER", newRole: "LIMITED" }))).toBe("ok");
    expect(checkRoleChange(change({ actorRole: "ADMIN", targetRole: "LIMITED", newRole: "MEMBER" }))).toBe("ok");
    expect(checkRoleChange(change({ actorRole: "ADMIN", targetRole: "MEMBER", newRole: "ADMIN" }))).toBe("forbidden");
    expect(checkRoleChange(change({ actorRole: "ADMIN", targetRole: "MEMBER", newRole: "OWNER" }))).toBe("forbidden");
    expect(checkRoleChange(change({ actorRole: "ADMIN", targetRole: "ADMIN", newRole: "MEMBER" }))).toBe("forbidden");
    expect(checkRoleChange(change({ actorRole: "ADMIN", targetRole: "OWNER", newRole: "MEMBER" }))).toBe("forbidden");
  });

  it("RF-NUC-34 (reglas de rol; sin evento): solo un OWNER concede o retira ADMIN y OWNER", () => {
    for (const newRole of ["OWNER", "ADMIN", "MEMBER", "LIMITED"] as const) {
      expect(checkRoleChange(change({ targetRole: "MEMBER", newRole })), newRole).toBe("ok");
    }
    expect(checkRoleChange(change({ targetRole: "ADMIN", newRole: "MEMBER" }))).toBe("ok");
    expect(checkRoleChange(change({ targetRole: "OWNER", newRole: "ADMIN" }))).toBe("ok");
  });

  it("RF-NUC-34 (reglas de rol; sin evento): por debajo de ADMIN nadie cambia roles, tampoco el suyo", () => {
    for (const actorRole of ["MEMBER", "LIMITED", "GUEST"] as const) {
      expect(checkRoleChange(change({ actorRole, targetRole: "LIMITED", newRole: "MEMBER" }))).toBe("forbidden");
      expect(checkRoleChange(change({ actorRole, self: true, targetRole: actorRole, newRole: "OWNER" }))).toBe("forbidden");
    }
  });

  it("RF-NUC-34 (reglas de rol; sin evento): nadie cambia su propio rol hacia arriba; hacia abajo, solo un OWNER", () => {
    expect(checkRoleChange(change({ actorRole: "ADMIN", self: true, targetRole: "ADMIN", newRole: "OWNER" }))).toBe("forbidden");
    expect(checkRoleChange(change({ actorRole: "ADMIN", self: true, targetRole: "ADMIN", newRole: "MEMBER" }))).toBe("forbidden");
    expect(checkRoleChange(change({ actorRole: "OWNER", self: true, targetRole: "OWNER", newRole: "ADMIN" }))).toBe("ok");
    expect(checkRoleChange(change({ actorRole: "OWNER", self: true, targetRole: "OWNER", newRole: "OWNER" }))).toBe("ok");
  });

  it("RF-NUC-34 (reglas de rol; sin evento): GUEST ni se asigna ni se retira a mano", () => {
    expect(checkRoleChange(change({ newRole: "GUEST" }))).toBe("forbidden");
    expect(checkRoleChange(change({ targetRole: "GUEST", newRole: "MEMBER" }))).toBe("forbidden");
  });

  it("RF-NUC-32 (nombre y rol): un miembro sin cuenta solo puede ser MEMBER o LIMITED", () => {
    expect(checkRoleChange(change({ targetHasAccount: false, newRole: "LIMITED" }))).toBe("ok");
    expect(checkRoleChange(change({ targetHasAccount: false, newRole: "ADMIN" }))).toBe("policy");
    expect(checkRoleChange(change({ targetHasAccount: false, newRole: "OWNER" }))).toBe("policy");
  });
});

describe("canRemoveMember", () => {
  it("RF-NUC-38: ADMIN expulsa a MEMBER, LIMITED y GUEST; solo OWNER expulsa a ADMIN u OWNER", () => {
    for (const target of MEMBER_ROLES) expect(canRemoveMember("OWNER", target), target).toBe(true);
    expect(canRemoveMember("ADMIN", "MEMBER")).toBe(true);
    expect(canRemoveMember("ADMIN", "LIMITED")).toBe(true);
    expect(canRemoveMember("ADMIN", "GUEST")).toBe(true);
    expect(canRemoveMember("ADMIN", "ADMIN")).toBe(false);
    expect(canRemoveMember("ADMIN", "OWNER")).toBe(false);
    for (const actor of ["MEMBER", "LIMITED", "GUEST"] as const) {
      for (const target of MEMBER_ROLES) expect(canRemoveMember(actor, target)).toBe(false);
    }
  });
});

describe("isClaimableMember", () => {
  it("RF-NUC-33: solo la ficha de un miembro activo sin cuenta; la de quien borró la suya, nunca", () => {
    expect(isClaimableMember({ status: "ACTIVE", hasAccount: false })).toBe(true);
    expect(isClaimableMember({ status: "ACTIVE", hasAccount: true })).toBe(false);
    for (const status of ["LEFT", "REMOVED"] as const) {
      expect(isClaimableMember({ status, hasAccount: false })).toBe(false);
    }
  });
});
