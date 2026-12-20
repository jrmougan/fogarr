import { describe, expect, it } from "vitest";
import { MEMBER_ROLES } from "@fogarr/core/kernel";
import { canAccessList, canAssignTo, canDeleteList, isVisibleToHousehold, listAudience, visibilityChange } from "./visibility";

const household = { visibility: "HOUSEHOLD", ownerMemberId: null, createdByMemberId: "ana" };
const privateOfAna = { visibility: "PRIVATE", ownerMemberId: "ana", createdByMemberId: "ana" };

describe("RF-LIS-02: visibilidad", () => {
  it("una lista del hogar la ven todos", () => {
    expect(canAccessList("ana", household)).toBe(true);
    expect(canAccessList("bea", household)).toBe(true);
  });

  it("CA1: una lista privada solo la ve su propietario, sea cual sea el rol de los demás (pregunta 5: ni siquiera el OWNER)", () => {
    expect(canAccessList("ana", privateOfAna)).toBe(true);
    // La regla no recibe el rol: no hay forma de que un rol alto la abra.
    expect(canAccessList("owner", privateOfAna)).toBe(false);
    expect(canAccessList("bea", privateOfAna)).toBe(false);
    expect(isVisibleToHousehold(privateOfAna)).toBe(false);
    expect(isVisibleToHousehold(household)).toBe(true);
  });

  it("falla en cerrado: RESTRICTED (v1) solo para quien la creó; un valor desconocido, para nadie", () => {
    expect(canAccessList("ana", { visibility: "RESTRICTED", ownerMemberId: null, createdByMemberId: "ana" })).toBe(true);
    expect(canAccessList("bea", { visibility: "RESTRICTED", ownerMemberId: null, createdByMemberId: "ana" })).toBe(false);
    expect(canAccessList("ana", { visibility: "SECRET", ownerMemberId: "ana", createdByMemberId: "ana" })).toBe(false);
  });

  it("CA2: a privada solo quien la creó o un ADMIN/OWNER, y pasa a ser de quien lo hace", () => {
    expect(visibilityChange({ memberId: "ana", role: "MEMBER" }, household, "PRIVATE")).toEqual({ ownerMemberId: "ana" });
    expect(visibilityChange({ memberId: "dani", role: "ADMIN" }, household, "PRIVATE")).toEqual({ ownerMemberId: "dani" });
    expect(visibilityChange({ memberId: "olga", role: "OWNER" }, household, "PRIVATE")).toEqual({ ownerMemberId: "olga" });
    expect(visibilityChange({ memberId: "bea", role: "MEMBER" }, household, "PRIVATE")).toBe("forbidden");
    expect(visibilityChange({ memberId: "eva", role: "LIMITED" }, household, "PRIVATE")).toBe("forbidden");
  });

  it("CA2: de privada al hogar, solo su propietario", () => {
    expect(visibilityChange({ memberId: "ana", role: "MEMBER" }, privateOfAna, "HOUSEHOLD")).toEqual({ ownerMemberId: null });
    for (const role of MEMBER_ROLES) expect(visibilityChange({ memberId: "otra", role }, privateOfAna, "HOUSEHOLD"), role).toBe("forbidden");
    expect(visibilityChange({ memberId: "ana", role: "MEMBER" }, household, "HOUSEHOLD")).toEqual({ ownerMemberId: null });
  });
});

describe("RF-LIS-17: destinatarios de los cambios de una lista", () => {
  it("una del hogar, todos (`null`); una privada, su propietario; RESTRICTED, quien la creó", () => {
    expect(listAudience(household)).toBeNull();
    expect(listAudience({ visibility: "PRIVATE", ownerMemberId: "dani", createdByMemberId: "ana" })).toEqual(["dani"]);
    expect(listAudience({ visibility: "RESTRICTED", ownerMemberId: null, createdByMemberId: "ana" })).toEqual(["ana"]);
  });

  it("coincide con `canAccessList` en cualquier combinación y, si no la ve nadie, no es una lista vacía", () => {
    for (const visibility of ["HOUSEHOLD", "PRIVATE", "RESTRICTED", "SECRET"]) {
      for (const ownerMemberId of [null, "ana", "bea"]) {
        for (const createdByMemberId of [null, "ana", "bea"]) {
          const list = { visibility, ownerMemberId, createdByMemberId };
          const audience = listAudience(list);
          for (const memberId of ["ana", "bea", "olga"]) expect(audience === null || audience.includes(memberId), JSON.stringify({ list, memberId })).toBe(canAccessList(memberId, list));
          expect(audience).not.toEqual([]);
        }
      }
    }
  });
});

describe("RF-LIS-15 CA2: asignación en listas privadas", () => {
  it("en una privada solo se asigna al propietario; en una del hogar, a cualquiera", () => {
    expect(canAssignTo(privateOfAna, "ana")).toBe(true);
    expect(canAssignTo(privateOfAna, "bea")).toBe(false);
    expect(canAssignTo(household, "bea")).toBe(true);
  });
});

describe("RF-LIS-03 CA4: borrar listas", () => {
  it("MEMBER solo las que creó; ADMIN y OWNER, cualquiera", () => {
    expect(canDeleteList({ memberId: "ana", role: "MEMBER" }, household)).toBe(true);
    expect(canDeleteList({ memberId: "bea", role: "MEMBER" }, household)).toBe(false);
    expect(canDeleteList({ memberId: "dani", role: "ADMIN" }, household)).toBe(true);
    expect(canDeleteList({ memberId: "olga", role: "OWNER" }, { createdByMemberId: null })).toBe(true);
    expect(canDeleteList({ memberId: "bea", role: "MEMBER" }, { createdByMemberId: null })).toBe(false);
  });
});
