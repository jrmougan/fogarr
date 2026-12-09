import { describe, expect, it } from "vitest";
import type { AnyContractProcedure } from "@orpc/contract";
import type { RouteMeta } from "@fogarr/core/contract";
import {
  CORE_PERMISSIONS,
  MODULE_IDS,
  buildPermissionIndex,
  validateDescriptors,
} from "@fogarr/core/kernel";
import { contract } from "./contract";
import { descriptors } from "./descriptors";
import { API_REVISION, MIN_CLIENT_REVISION, MIN_SERVER_REVISION, checkCompatibility } from "./revision";

interface ProcedureInfo {
  name: string;
  owner: string;
  meta: RouteMeta;
  method: string | undefined;
  path: string | undefined;
}

function isProcedure(value: unknown): value is AnyContractProcedure {
  return typeof value === "object" && value !== null && "~orpc" in value;
}

function collect(node: unknown, path: string[] = []): ProcedureInfo[] {
  if (isProcedure(node)) {
    const def = node["~orpc"];
    return [
      {
        name: path.join("."),
        owner: path[0] ?? "",
        meta: def.meta as RouteMeta,
        method: def.route.method,
        path: def.route.path,
      },
    ];
  }
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([key, child]) => collect(child, [...path, key]));
}

const procedures = collect(contract);
const permissionIndex = buildPermissionIndex(descriptors);

describe("descriptores", () => {
  it("son válidos y no chocan entre sí", () => {
    expect(validateDescriptors(descriptors)).toEqual([]);
  });

  it("los descriptores y el contrato listan los mismos módulos", () => {
    expect(descriptors.map((descriptor) => descriptor.id)).toEqual([...MODULE_IDS]);
    expect(Object.keys(contract)).toEqual(["core", ...MODULE_IDS]);
  });

  it("los permisos de los módulos no pisan los del núcleo", () => {
    const coreKeys = new Set(CORE_PERMISSIONS.map((permission) => permission.key));
    for (const descriptor of descriptors) {
      for (const permission of descriptor.permissions) expect(coreKeys.has(permission.key)).toBe(false);
    }
  });
});

describe("contrato", () => {
  it("tiene procedimientos", () => {
    expect(procedures.length).toBeGreaterThan(0);
  });

  it.each(procedures)("$name declara método, ruta, since y permiso (o public)", (procedure) => {
    expect(procedure.method).toBeDefined();
    expect(procedure.path).toMatch(/^\//);
    expect(procedure.meta.since).toBeGreaterThanOrEqual(1);
    expect(procedure.meta.since).toBeLessThanOrEqual(API_REVISION);
    const isHouseholdRoute = procedure.path?.includes("{householdId}") ?? false;
    if (procedure.meta.public) {
      expect(procedure.meta.permission).toBeUndefined();
      expect(isHouseholdRoute, "una ruta pública no es de hogar").toBe(false);
    } else if (isHouseholdRoute) {
      expect(procedure.meta.module, "toda ruta de hogar declara su módulo").toBeDefined();
      expect(procedure.meta.permission, "toda ruta de hogar declara permiso").toBeDefined();
      expect(permissionIndex.has(procedure.meta.permission ?? "")).toBe(true);
    } else {
      // Ruta de cuenta (`/me`…): basta un actor autenticado; no hay hogar del que pedir permiso.
      expect(procedure.owner).toBe("core");
      expect(procedure.meta.module).toBeUndefined();
      expect(procedure.meta.permission).toBeUndefined();
    }
  });

  it.each(procedures.filter((procedure) => procedure.owner !== "core"))(
    "$name es una ruta de hogar de su módulo",
    (procedure) => {
      expect(procedure.meta.module).toBe(procedure.owner);
      expect(procedure.path?.startsWith(`/households/{householdId}/${procedure.owner}/`)).toBe(true);
      expect(procedure.meta.permission?.startsWith(`${procedure.owner}.`)).toBe(true);
    },
  );

  it("no hay dos procedimientos con el mismo método y ruta", () => {
    const keys = procedures.map((procedure) => `${procedure.method} ${procedure.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("revisión", () => {
  it("las constantes son coherentes", () => {
    expect(MIN_SERVER_REVISION).toBeLessThanOrEqual(API_REVISION);
    expect(MIN_CLIENT_REVISION).toBeLessThanOrEqual(API_REVISION);
  });

  it("negocia la compatibilidad con el servidor", () => {
    expect(checkCompatibility({ revision: API_REVISION, minClientRevision: 1 })).toBe("ok");
    expect(checkCompatibility({ revision: 0, minClientRevision: 1 })).toBe("server-too-old");
    expect(checkCompatibility({ revision: API_REVISION, minClientRevision: API_REVISION + 1 })).toBe(
      "client-too-old",
    );
  });
});
