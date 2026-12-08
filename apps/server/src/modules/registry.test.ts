import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { descriptors } from "@fogarr/api/descriptors";
import { contract } from "@fogarr/api/contract";
import { MODULE_IDS } from "@fogarr/core/kernel";
import { makeDescriptor } from "@fogarr/core/testing";
import { defineRegistry, validateManifests, type ServerModuleManifest } from "@/core/kernel";
import { TENANT_MODELS, CATALOG_MODELS } from "@/core/db";
import { moduleMessages } from "./messages";
import { registry } from "./registry";

const schemaDir = join(import.meta.dirname, "../../prisma/schema");

describe("registro de módulos del servidor", () => {
  it("contiene los mismos módulos que los descriptores y el contrato compartidos", () => {
    expect(registry.descriptors.map((descriptor) => descriptor.id)).toEqual([...MODULE_IDS]);
    expect(registry.descriptors).toEqual(descriptors);
    expect(Object.keys(contract).filter((key) => key !== "core")).toEqual([...MODULE_IDS]);
  });

  it("la lista de textos (messages.ts) enumera los mismos módulos", () => {
    expect(Object.keys(moduleMessages)).toEqual([...MODULE_IDS]);
  });

  it("no tiene problemas de validación", () => {
    expect(validateManifests(registry.manifests)).toEqual([]);
  });

  it("cada módulo declara modelos Prisma que existen en SU fichero de esquema", () => {
    for (const manifest of registry.manifests) {
      const source = readFileSync(join(schemaDir, `${manifest.descriptor.id}.prisma`), "utf8");
      const inFile = [...source.matchAll(/^model (\w+) \{/gm)].map((match) => match[1]);
      expect([...manifest.models].sort(), manifest.descriptor.id).toEqual(inFile.sort());
      for (const model of manifest.models) {
        expect(TENANT_MODELS.has(model) || CATALOG_MODELS.has(model), model).toBe(true);
      }
    }
  });

  it("todos los routers y resolutores se pueden cargar", async () => {
    for (const manifest of registry.manifests) {
      const router = await manifest.router();
      expect(Object.keys(router)).toEqual(Object.keys(contract[manifest.descriptor.id]));
      for (const load of Object.values(manifest.resolvers)) expect(typeof (await load())).toBe("function");
    }
  });
});

describe("validateManifests", () => {
  const manifest = (overrides: Partial<ServerModuleManifest> = {}): ServerModuleManifest => ({
    descriptor: makeDescriptor("pets"),
    models: [],
    router: async () => ({}),
    resolvers: {},
    ...overrides,
  });

  it("acepta un manifiesto mínimo", () => {
    expect(validateManifests([manifest()])).toEqual([]);
  });

  it("detecta resolutores que faltan, eventos sin emisor y trabajos sin prefijo", () => {
    const problems = validateManifests([
      manifest({
        descriptor: makeDescriptor("pets", {
          entities: [{ type: "pet", labelKey: "pets.entity.pet", icon: "PawPrint", href: () => "/pets", attachable: false, remindable: false, costable: false }],
        }),
        consumes: [{ event: "nadie.lo.emite", handler: async () => async () => {} }],
        jobs: [{ name: "otro.trabajo", handler: async () => async () => {} }],
      }),
    ]);
    expect(problems.join("\n")).toContain('falta el resolutor de "pet"');
    expect(problems.join("\n")).toContain("nadie.lo.emite");
    expect(problems.join("\n")).toContain("otro.trabajo");
  });

  it("exige providers.sync a los módulos replica y reserva providers.costs a expenses", () => {
    const problems = validateManifests([
      manifest({
        descriptor: makeDescriptor("pets", { offline: { level: "replica" } }),
        providers: { costs: async () => ({}) as never },
      }),
    ]);
    expect(problems.join("\n")).toContain("providers.sync");
    expect(problems.join("\n")).toContain("providers.costs");
    expect(() => defineRegistry([manifest({ jobs: [{ name: "x", handler: async () => async () => {} }] })])).toThrow();
  });
});
