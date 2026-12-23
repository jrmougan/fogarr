import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ModuleDescriptor } from "./module";
import {
  ARCHIVED_WRITE_PERMISSIONS,
  buildPermissionIndex,
  effectivePermissions,
  evaluateOnResource,
  evaluatePermission,
  permissionDenial,
  type PermissionSubject,
} from "./permissions";

const vehicles: ModuleDescriptor = {
  id: "vehicles",
  nameKey: "vehicles.module.name",
  descriptionKey: "vehicles.module.description",
  icon: "Car",
  version: 1,
  defaultEnabled: { HOME: true },
  allowedHouseholdTypes: ["HOME"],
  routes: { basePath: "/vehicles", apiBasePath: "/vehicles" },
  navigation: [],
  permissions: [
    { key: "vehicles.vehicle.read", labelKey: "vehicles.perm.read", minRole: "LIMITED" },
    { key: "vehicles.vehicle.update", labelKey: "vehicles.perm.update", minRole: "MEMBER" },
    { key: "vehicles.record.delete", labelKey: "vehicles.perm.recordDelete", minRole: "MEMBER", ownOnly: true },
  ],
  entities: [],
  events: [{ name: "vehicles.vehicle.created", schema: z.object({ vehicleId: z.string() }), audit: true }],
  offline: { level: "cache" },
};

const index = buildPermissionIndex([vehicles]);

function subject(overrides: Partial<PermissionSubject> = {}): PermissionSubject {
  return {
    role: "MEMBER",
    householdStatus: "ACTIVE",
    enabledModules: new Set(["vehicles"]),
    ...overrides,
  };
}

describe("evaluatePermission", () => {
  it("exige que el rol alcance el mínimo", () => {
    expect(evaluatePermission(index, subject(), "vehicles.vehicle.update")).toBe(true);
    expect(evaluatePermission(index, subject({ role: "LIMITED" }), "vehicles.vehicle.update")).toBe(false);
    expect(evaluatePermission(index, subject({ role: "LIMITED" }), "vehicles.vehicle.read")).toBe(true);
    expect(evaluatePermission(index, subject({ role: "GUEST" }), "vehicles.vehicle.read")).toBe(false);
  });

  it("deniega todo si el módulo no está activo en el hogar", () => {
    const inactive = subject({ role: "OWNER", enabledModules: new Set() });
    expect(evaluatePermission(index, inactive, "vehicles.vehicle.read")).toBe(false);
    expect(evaluatePermission(index, inactive, "core.household.read")).toBe(true);
  });

  it("un hogar archivado es de solo lectura", () => {
    const archived = subject({ role: "OWNER", householdStatus: "ARCHIVED" });
    expect(evaluatePermission(index, archived, "vehicles.vehicle.read")).toBe(true);
    expect(evaluatePermission(index, archived, "vehicles.vehicle.update")).toBe(false);
    expect(evaluatePermission(index, archived, "core.household.update")).toBe(false);
  });

  it("aplica el acceso por miembro y módulo", () => {
    expect(
      evaluatePermission(index, subject({ moduleAccess: { vehicles: "NONE" } }), "vehicles.vehicle.read"),
    ).toBe(false);
    const readOnly = subject({ moduleAccess: { vehicles: "READ" } });
    expect(evaluatePermission(index, readOnly, "vehicles.vehicle.read")).toBe(true);
    expect(evaluatePermission(index, readOnly, "vehicles.vehicle.update")).toBe(false);
    expect(
      evaluatePermission(index, subject({ moduleAccess: { vehicles: "WRITE" } }), "vehicles.vehicle.update"),
    ).toBe(true);
  });

  it("deniega las claves desconocidas", () => {
    expect(evaluatePermission(index, subject({ role: "OWNER" }), "vehicles.vehicle.fly")).toBe(false);
    expect(evaluatePermission(index, subject({ role: "OWNER" }), "nope.thing.read")).toBe(false);
  });

  it("aplica los permisos del núcleo por rol", () => {
    expect(evaluatePermission(index, subject({ role: "ADMIN" }), "core.household.manageModules")).toBe(true);
    expect(evaluatePermission(index, subject({ role: "MEMBER" }), "core.household.manageModules")).toBe(false);
    expect(evaluatePermission(index, subject({ role: "ADMIN" }), "core.household.delete")).toBe(false);
  });
});

describe("evaluateOnResource", () => {
  it("por debajo de ADMIN, ownOnly solo aplica a recursos propios", () => {
    const member = { ...subject(), memberId: "m1" };
    expect(evaluateOnResource(index, member, "vehicles.record.delete", { createdByMemberId: "m1" })).toBe(true);
    expect(evaluateOnResource(index, member, "vehicles.record.delete", { createdByMemberId: "m2" })).toBe(false);
    const admin = { ...subject({ role: "ADMIN" }), memberId: "m1" };
    expect(evaluateOnResource(index, admin, "vehicles.record.delete", { createdByMemberId: "m2" })).toBe(true);
  });
});

describe("effectivePermissions", () => {
  it("lista solo lo que el miembro puede hacer", () => {
    const keys = effectivePermissions(index, subject({ role: "LIMITED" }));
    expect(keys).toContain("vehicles.vehicle.read");
    expect(keys).toContain("core.household.read");
    expect(keys).not.toContain("vehicles.vehicle.update");
  });
});

describe("permissionDenial", () => {
  it("RF-NUC-25 (ACTIVE y ARCHIVED; sin SETTLING ni evento): en un hogar archivado siguen valiendo cambiar el estado, borrar y exportar", () => {
    const owner = subject({ role: "OWNER", householdStatus: "ARCHIVED" });
    for (const key of ARCHIVED_WRITE_PERMISSIONS) expect(evaluatePermission(index, owner, key), key).toBe(true);
    expect(evaluatePermission(index, owner, "core.household.manageModules")).toBe(false);
    expect(evaluatePermission(index, owner, "core.member.manage")).toBe(false);
  });

  it("distingue «sin rol» de «hogar archivado»: el estado solo se alega a quien tendría permiso", () => {
    const archived = (role: PermissionSubject["role"]) => subject({ role, householdStatus: "ARCHIVED" });
    expect(permissionDenial(index, archived("OWNER"), "core.household.update")).toBe("archived");
    expect(permissionDenial(index, archived("MEMBER"), "core.household.update")).toBe("role");
    expect(permissionDenial(index, archived("MEMBER"), "core.household.archive")).toBe("role");
    expect(permissionDenial(index, archived("MEMBER"), "vehicles.vehicle.update")).toBe("archived");
    expect(permissionDenial(index, archived("MEMBER"), "vehicles.vehicle.read")).toBeNull();
  });

  it("da el motivo de cada denegación", () => {
    expect(permissionDenial(index, subject(), "vehicles.vehicle.fly")).toBe("unknown");
    expect(permissionDenial(index, subject({ enabledModules: new Set() }), "vehicles.vehicle.read")).toBe("module");
    expect(permissionDenial(index, subject({ moduleAccess: { vehicles: "READ" } }), "vehicles.vehicle.update")).toBe("access");
    expect(permissionDenial(index, subject({ role: "LIMITED" }), "vehicles.vehicle.update")).toBe("role");
  });

  it("RF-NUC-141 (permisos): con una clave de solo lectura solo quedan los `.read`, y falta de rol se sigue llamando falta de rol", () => {
    const owner = subject({ role: "OWNER", readOnly: true });
    expect(permissionDenial(index, owner, "vehicles.vehicle.read")).toBeNull();
    expect(permissionDenial(index, owner, "vehicles.vehicle.update")).toBe("readOnly");
    expect(permissionDenial(index, subject({ role: "LIMITED", readOnly: true }), "vehicles.vehicle.update")).toBe("role");
    // Tampoco las escrituras que un hogar archivado sí admite.
    for (const key of ARCHIVED_WRITE_PERMISSIONS) expect(permissionDenial(index, { ...owner, householdStatus: "ARCHIVED" }, key), key).toBe("readOnly");
    const keys = effectivePermissions(index, owner);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((key) => !key.endsWith(".read"))).toEqual([]);
  });
});
