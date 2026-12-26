import { describe, expect, it } from "vitest";
import type { AnyContractProcedure } from "@orpc/contract";
import type { RouteMeta } from "@fogarr/core/contract";
import {
  CORE_PERMISSIONS,
  HOUSEHOLD_TYPES,
  MODULE_IDS,
  buildPermissionIndex,
  initialModules,
  isModuleAllowed,
  validateDescriptors,
} from "@fogarr/core/kernel";
import openapi from "../openapi.json";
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

  it("RF-NUC-60: Mascotas se admite en HOME, PERSONAL y GROUP, pero solo nace activo en HOME; Vehículos y Mantenimiento, solo en HOME", () => {
    const allowed = (id: string) => HOUSEHOLD_TYPES.filter((type) => isModuleAllowed(descriptors.find((descriptor) => descriptor.id === id)!, type));
    expect([...allowed("pets")].sort()).toEqual(["GROUP", "HOME", "PERSONAL"]);
    expect(allowed("vehicles")).toEqual(["HOME"]);
    expect(allowed("maintenance")).toEqual(["HOME"]);
    expect(initialModules(descriptors, "HOME", [])).toEqual([...MODULE_IDS]);
    expect(initialModules(descriptors, "PERSONAL", [])).toEqual(["expenses", "lists"]);
    expect(initialModules(descriptors, "GROUP", [])).toEqual(["expenses", "lists"]);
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

  it("RF-NUC-67 (administración): `/admin/…` y `meta.admin` van siempre juntos, en rutas del núcleo que no son públicas, ni de hogar, ni offline", () => {
    const admin = procedures.filter((procedure) => procedure.meta.admin || procedure.path?.startsWith("/admin"));
    expect(admin.length).toBeGreaterThan(0);
    for (const procedure of admin) {
      expect(procedure.meta.admin, procedure.name).toBe(true);
      expect(procedure.path, procedure.name).toMatch(/^\/admin\//);
      expect(procedure.name).toMatch(/^core\.admin[A-Z]/);
      expect(procedure.meta.public ?? false, procedure.name).toBe(false);
      expect(procedure.meta.offline ?? false, procedure.name).toBe(false);
      expect(procedure.path, procedure.name).not.toContain("{householdId}");
    }
  });

  it("no hay dos procedimientos con el mismo método y ruta", () => {
    const keys = procedures.map((procedure) => `${procedure.method} ${procedure.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

/** Nombres de todas las propiedades de un esquema JSON, a cualquier profundidad. */
function propertyNames(schema: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) for (const item of schema) propertyNames(item, found);
  else if (typeof schema === "object" && schema !== null) {
    for (const [key, value] of Object.entries(schema)) {
      if (key === "properties" && typeof value === "object" && value !== null) for (const name of Object.keys(value)) found.add(name);
      propertyNames(value, found);
    }
  }
  return found;
}

interface OpenApiOperation {
  operationId?: string;
  parameters?: Array<{ name: string; in: string; required?: boolean }>;
  responses?: Record<string, unknown>;
  "x-fogarr-offline"?: boolean;
}
const operations = Object.entries(openapi.paths as Record<string, Record<string, OpenApiOperation>>).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({ key: `${method.toUpperCase()} ${path}`, operation })),
);

describe("procedimientos offline e idempotencia", () => {
  const offline = procedures.filter((procedure) => procedure.meta.offline);
  /** Lo que delata un secreto en una respuesta: tokens, códigos, contraseñas, hashes. */
  const SECRET_FIELD = /token|secret|password|hash|code$/i;
  /**
   * Campos que el patrón señala y NO son secretos, uno a uno y con su motivo. `failureCode`
   * (lectura de un ticket): enumerado cerrado con la causa del fallo (`TIMEOUT`…), no un código de un solo uso.
   */
  const NOT_SECRET = new Set(["failureCode"]);
  /** Procedimientos cuya respuesta lleva un secreto de un solo uso, o que solo tienen sentido una vez. */
  const NEVER_OFFLINE = [
    "core.setup.run",
    "core.registration.register",
    "core.passwordReset.complete",
    "core.me.changePassword",
    "core.me.changeEmail",
    "core.me.confirmEmail",
    "core.me.remove",
    "core.households.remove",
    "core.invites.create",
    "core.invites.claim",
    "core.invites.preview",
    "core.devices.createPairing",
    "core.devices.token",
    "core.apiKeys.create",
    "core.adminUsers.create",
    "core.adminUsers.createResetLink",
  ];

  it("RF-NUC-160 (qué puede ser offline): todo procedimiento `offline: true` es una escritura de hogar con permiso, nunca pública ni de lectura", () => {
    expect(offline.map((procedure) => procedure.name)).toContain("core.attachments.upload");
    for (const procedure of offline) {
      expect(procedure.method, procedure.name).not.toBe("GET");
      expect(procedure.meta.public, procedure.name).toBeFalsy();
      expect(procedure.path, procedure.name).toContain("{householdId}");
      expect(procedure.meta.permission, procedure.name).toBeDefined();
    }
  });

  it("RNF-NUC-02 (respuestas guardadas sin secretos): la respuesta de un procedimiento `offline: true` se guarda 30 días, así que ninguno devuelve tokens, códigos ni contraseñas, y los que los emiten no son offline", () => {
    for (const name of NEVER_OFFLINE) {
      const procedure = procedures.find((candidate) => candidate.name === name);
      expect(procedure, `${name} existe en el contrato`).toBeDefined();
      expect(procedure?.meta.offline, name).toBeFalsy();
    }
    // La salida, tal como la publica openapi.json (que `pnpm api:check` mantiene igual al contrato).
    for (const procedure of offline) {
      const operation = operations.find(({ key }) => key === `${procedure.method} ${procedure.path}`)?.operation;
      expect(operation?.responses, `${procedure.name} está en openapi.json`).toBeDefined();
      const success = Object.entries(operation?.responses ?? {}).filter(([status]) => status.startsWith("2"));
      expect(success.length, procedure.name).toBeGreaterThan(0);
      const names = [...propertyNames(success.map(([, response]) => response))];
      expect(names.filter((name) => SECRET_FIELD.test(name) && !NOT_SECRET.has(name)), procedure.name).toEqual([]);
      // La comprobación mira de verdad los campos de la salida.
      if (procedure.name === "core.attachments.upload") expect(names).toEqual(expect.arrayContaining(["id", "mimeType", "createdAt"]));
    }
  });

  it("RF-NUC-160, RF-NUC-149 (cabecera en el documento): openapi.json declara `Idempotency-Key` y `x-fogarr-offline` en los procedimientos offline, y solo en ellos", () => {
    const expected = offline.map((procedure) => `${procedure.method} ${procedure.path}`).sort();
    const marked = operations.filter(({ operation }) => operation["x-fogarr-offline"] === true).map(({ key }) => key);
    const withHeader = operations
      .filter(({ operation }) => operation.parameters?.some((parameter) => parameter.name === "Idempotency-Key" && parameter.in === "header" && parameter.required === false))
      .map(({ key }) => key);
    expect(marked.sort()).toEqual(expected);
    expect(withHeader.sort()).toEqual(expected);
  });
});

describe("documento OpenAPI", () => {
  it("RF-NUC-149 (documento versionado): packages/api/openapi.json es OpenAPI 3.1, lleva la revisión actual y una operación por cada procedimiento del contrato, con su nombre como operationId", () => {
    expect(openapi.openapi).toMatch(/^3\.1\./);
    expect(openapi["x-api-revision"]).toBe(API_REVISION);
    const byKey = new Map(operations.map(({ key, operation }) => [key, operation.operationId]));
    expect(byKey.size).toBe(procedures.length);
    for (const procedure of procedures) expect(byKey.get(`${procedure.method} ${procedure.path}`), procedure.name).toBe(procedure.name);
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
