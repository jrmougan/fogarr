import { describe, expect, it } from "vitest";
import { MEMBER_ROLES } from "@fogarr/core/kernel";
import { canAccessList, canAssignTo, canDeleteList, canManageMembers, isVisibleToHousehold, listAudience, visibilityChange } from "./visibility";

const household = { visibility: "HOUSEHOLD", ownerMemberId: null, createdByMemberId: "ana", sharedWithMemberIds: [] };
const privateOfAna = { visibility: "PRIVATE", ownerMemberId: "ana", createdByMemberId: "ana", sharedWithMemberIds: [] };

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

  it("RF-LIS-26 CA1: una restringida la ven quien la creó y las personas incluidas, nadie más; un valor desconocido, nadie", () => {
    expect(canAccessList("ana", { visibility: "RESTRICTED", ownerMemberId: null, createdByMemberId: "ana", sharedWithMemberIds: [] })).toBe(true);
    expect(canAccessList("bea", { visibility: "RESTRICTED", ownerMemberId: null, createdByMemberId: "ana", sharedWithMemberIds: [] })).toBe(false);
    const withBea = { visibility: "RESTRICTED", ownerMemberId: null, createdByMemberId: "ana", sharedWithMemberIds: ["bea"] };
    expect(canAccessList("bea", withBea)).toBe(true);
    expect(canAccessList("olga", withBea)).toBe(false);
    expect(canAssignTo(withBea, "bea")).toBe(true);
    expect(canAssignTo(withBea, "olga")).toBe(false);
    expect(canAccessList("ana", { visibility: "SECRET", ownerMemberId: "ana", createdByMemberId: "ana", sharedWithMemberIds: [] })).toBe(false);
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

describe("RF-LIS-26: con quién se comparte", () => {
  const shared = { visibility: "RESTRICTED", ownerMemberId: null, createdByMemberId: "ana", sharedWithMemberIds: ["bea"] };
  const by = (memberId: string, role: "MEMBER" | "OWNER" = "MEMBER") => ({ memberId, role });

  it("CA2: a restringida, y desde ella a otra, solo quien la creó", () => {
    expect(visibilityChange(by("ana"), household, "RESTRICTED")).toEqual({ ownerMemberId: null });
    expect(visibilityChange(by("olga", "OWNER"), household, "RESTRICTED")).toBe("forbidden");
    expect(visibilityChange(by("ana"), privateOfAna, "RESTRICTED")).toEqual({ ownerMemberId: null });
    // Privada de Dani, creada por Ana: Dani no puede restringirla (se la volvería a enseñar a Ana), ni Ana, que no la ve.
    const taken = { ...privateOfAna, ownerMemberId: "dani" };
    expect(visibilityChange(by("dani"), taken, "RESTRICTED")).toBe("forbidden");
    expect(visibilityChange(by("ana"), taken, "RESTRICTED")).toBe("forbidden");
    expect(visibilityChange(by("ana"), shared, "PRIVATE")).toEqual({ ownerMemberId: "ana" });
    expect(visibilityChange(by("bea", "OWNER"), shared, "HOUSEHOLD")).toBe("forbidden");
    expect(visibilityChange(by("bea", "OWNER"), shared, "PRIVATE")).toBe("forbidden");
  });

  it("CA3: si quien la creó ya no está, cualquiera de los que la ven la abre al hogar, pero nadie se la queda; si vuelve, manda otra vez", () => {
    expect(visibilityChange(by("bea"), shared, "HOUSEHOLD", true)).toBe("forbidden");
    expect(visibilityChange(by("bea"), shared, "HOUSEHOLD", false)).toEqual({ ownerMemberId: null });
    expect(visibilityChange(by("bea"), { ...shared, createdByMemberId: null }, "HOUSEHOLD", false)).toEqual({ ownerMemberId: null });
    expect(visibilityChange(by("olga", "OWNER"), shared, "HOUSEHOLD", false)).toBe("forbidden");
    expect(visibilityChange(by("bea", "OWNER"), shared, "PRIVATE", false)).toBe("forbidden");
    // En las demás no cambia nada.
    expect(visibilityChange(by("bea"), privateOfAna, "HOUSEHOLD", false)).toBe("forbidden");
    expect(visibilityChange(by("bea"), household, "RESTRICTED", false)).toBe("forbidden");
  });

  it("CA2: cambia las personas quien la creó; si ya no está, cualquiera de los que la ven", () => {
    expect(canManageMembers("ana", shared, true)).toBe(true);
    expect(canManageMembers("bea", shared, true)).toBe(false);
    expect(canManageMembers("bea", shared, false)).toBe(true);
    expect(canManageMembers("olga", shared, false)).toBe(false);
    expect(canManageMembers("ana", household, true)).toBe(false);
  });
});

describe("RF-LIS-17: destinatarios de los cambios de una lista", () => {
  it("una del hogar, todos (`null`); una privada, su propietario; RESTRICTED, quien la creó", () => {
    expect(listAudience(household)).toBeNull();
    expect(listAudience({ visibility: "PRIVATE", ownerMemberId: "dani", createdByMemberId: "ana", sharedWithMemberIds: [] })).toEqual(["dani"]);
    expect(listAudience({ visibility: "RESTRICTED", ownerMemberId: null, createdByMemberId: "ana", sharedWithMemberIds: [] })).toEqual(["ana"]);
  });

  it("coincide con `canAccessList` en cualquier combinación y, si no la ve nadie, no es una lista vacía", () => {
    for (const visibility of ["HOUSEHOLD", "PRIVATE", "RESTRICTED", "SECRET"]) {
      for (const ownerMemberId of [null, "ana", "bea"]) {
        for (const createdByMemberId of [null, "ana", "bea"]) {
          for (const sharedWithMemberIds of visibility === "RESTRICTED" ? [[], ["bea"], ["ana", "olga"]] : [[]]) {
          const list = { visibility, ownerMemberId, createdByMemberId, sharedWithMemberIds };
          const audience = listAudience(list);
          for (const memberId of ["ana", "bea", "olga"]) expect(audience === null || audience.includes(memberId), JSON.stringify({ list, memberId })).toBe(canAccessList(memberId, list));
          expect(audience).not.toEqual([]);
          }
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
