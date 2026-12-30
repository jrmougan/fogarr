import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { descriptors } from "@fogarr/api/descriptors";
import { contract } from "@fogarr/api/contract";
import { COST_PROVIDER, MODULE_IDS } from "@fogarr/core/kernel";
import { makeDescriptor } from "@fogarr/core/testing";
import { defineRegistry, validateManifests, type ServerModuleManifest } from "@/core/kernel";
import { ALL_TABLES, tableScope } from "@/core/db";
import { moduleMessages } from "./messages";
import { registry } from "./registry";

const migrationsDir = join(import.meta.dirname, "../../migrations");
const migrationSql = (owner: string) =>
  readdirSync(join(migrationsDir, owner))
    .map((file) => readFileSync(join(migrationsDir, owner, file), "utf8"))
    .join("\n");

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

  it("cada módulo declara exactamente las tablas de SU prefijo, todas de hogar o catálogos", () => {
    for (const manifest of registry.manifests) {
      const id = manifest.descriptor.id;
      const owned = ALL_TABLES.filter((table) => table.startsWith(`${id}_`));
      expect([...manifest.tables].sort(), id).toEqual([...owned].sort());
      for (const table of manifest.tables) {
        expect(["tenant", "catalog"], table).toContain(tableScope(table));
        // La tabla sale de una migración del propio módulo.
        expect(migrationSql(id), table).toContain(`CREATE TABLE "${table}"`);
      }
    }
  });

  it("RF-LIS-02 (actividad): `providers.visibility` solo nombra entidades y eventos auditados del propio módulo, y Listas la declara para todas las suyas", async () => {
    const governed: Record<string, string[]> = {};
    for (const { descriptor, providers } of registry.manifests) {
      if (!providers?.visibility) continue;
      const provider = await providers.visibility();
      governed[descriptor.id] = Object.keys(provider).sort();
      for (const [entityType, { deletedEvent }] of Object.entries(provider)) {
        expect(descriptor.entities.map((entity) => entity.type), entityType).toContain(entityType);
        if (deletedEvent !== undefined) expect(descriptor.events.find((event) => event.name === deletedEvent)?.audit, deletedEvent).toBe(true);
      }
    }
    // `memberScoped` es lo que miran los adjuntos y el archivador: tiene que decir lo mismo.
    const scoped = registry.descriptors.flatMap(({ id, entities }) => entities.filter((entity) => entity.memberScoped).map((entity) => `${id}.${entity.type}`));
    expect(scoped.sort()).toEqual(Object.entries(governed).flatMap(([id, types]) => types.map((type) => `${id}.${type}`)).sort());
    expect(governed).toEqual({ lists: registry.get("lists")?.descriptor.entities.map((entity) => entity.type).sort() });
  });

  it("todos los routers y resolutores se pueden cargar", async () => {
    for (const manifest of registry.manifests) {
      const router = await manifest.router();
      expect(Object.keys(router)).toEqual(Object.keys(contract[manifest.descriptor.id]));
      for (const load of Object.values(manifest.resolvers)) expect(typeof (await load())).toBe("function");
    }
    // Es la primera que importa el código de todos los módulos: en el CI roza los 5 s por defecto y crece con cada uno.
  }, 30_000);

  it("RF-NUC-134: todo módulo trae su exportador y decide sobre cada una de sus tablas; omitir una exige el motivo", async () => {
    for (const manifest of registry.manifests) {
      const id = manifest.descriptor.id;
      const exporter = await manifest.providers?.export?.();
      expect(exporter?.formatVersion, id).toBeGreaterThanOrEqual(1);
      expect(Object.keys(exporter?.tables ?? {}).sort(), id).toEqual([...manifest.tables].sort());
      for (const [table, decision] of Object.entries(exporter?.tables ?? {})) {
        if (decision !== "exported") expect(decision.omitted.trim(), table).not.toBe("");
      }
    }
  });

  it("RF-NUC-120 (proveedores): todo módulo trae su búsqueda y decide sobre cada una de sus entidades; omitir una exige el motivo", async () => {
    for (const { descriptor, providers } of registry.manifests) {
      const provider = await providers?.search?.();
      expect(typeof provider?.search, descriptor.id).toBe("function");
      expect(Object.keys(provider?.entities ?? {}).sort(), descriptor.id).toEqual(descriptor.entities.map((entity) => entity.type).sort());
      for (const [type, decision] of Object.entries(provider?.entities ?? {})) {
        if (decision !== "searched") expect(decision.omitted.trim(), type).not.toBe("");
      }
    }
  });

  it("RF-NUC-126 (proveedor): el único proveedor de costes es el de `COST_PROVIDER`, completo y con su permiso declarado", async () => {
    const providers = registry.manifests.filter((manifest) => manifest.providers?.costs);
    expect(providers.map((manifest) => manifest.descriptor.id)).toEqual([COST_PROVIDER.moduleId]);
    expect(providers[0]?.descriptor.permissions.map((permission) => permission.key)).toContain(COST_PROVIDER.createPermission);
    const provider = await providers[0]?.providers?.costs?.();
    for (const method of ["create", "claim", "update", "remove", "release", "describe"] as const) expect(typeof provider?.[method], method).toBe("function");
  });
});

describe("validateManifests", () => {
  const exporter = async () => ({ formatVersion: 1, tables: {}, export: async () => {} });
  const manifest = (overrides: Partial<ServerModuleManifest> = {}): ServerModuleManifest => ({
    descriptor: makeDescriptor("pets"),
    tables: [],
    router: async () => ({}),
    resolvers: {},
    providers: { export: exporter },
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

  it("RF-NUC-175: un formulario de cierre exige una entidad con recordatorios, un tipo propio y un permiso declarado", () => {
    const entity = { type: "pet", labelKey: "pets.entity.pet", icon: "PawPrint", href: () => "/pets", attachable: false, remindable: false, costable: false } as const;
    const problems = validateManifests([
      manifest({ descriptor: makeDescriptor("pets", { entities: [{ ...entity, reminderForms: [{ kind: "lists.otro", permission: "pets.nadie.create", href: () => "/pets" }] }] }), resolvers: { pet: async () => async () => ({}) } as never }),
    ]).join("\n");
    expect(problems).toContain("lists.otro");
    expect(problems).toContain("pets.nadie.create");
  });

  it("RF-NUC-175 (e): lo que no se omite exige una entidad con recordatorios y un tipo propio", () => {
    const entity = { type: "pet", labelKey: "pets.entity.pet", icon: "PawPrint", href: () => "/pets", attachable: false, remindable: true, costable: false } as const;
    const problemsOf = (kind: string) =>
      validateManifests([manifest({ descriptor: makeDescriptor("pets", { entities: [{ ...entity, unskippableReminders: [kind] }] }), resolvers: { pet: async () => async () => ({}) } as never })]).join("\n");
    expect(problemsOf("lists.otro")).toContain("lists.otro");
    expect(problemsOf("pets.cita")).not.toContain("pets.cita");
  });

  it("RF-NUC-55 (eventos consumidos): consumir un evento que nadie emite, o dos veces el mismo, es un problema; los del núcleo y los de otro módulo valen", () => {
    const handler = async () => async () => {};
    const emitter = manifest({
      descriptor: makeDescriptor("lists", { events: [{ name: "lists.list.created", schema: z.object({ listId: z.string() }), audit: true }] }),
    });
    expect(
      validateManifests([
        emitter,
        manifest({
          descriptor: makeDescriptor("pets"),
          consumes: [
            { event: "core.member.left", handler },
            { event: "core.attachment.deleted", handler, mode: "inline" },
            { event: "lists.list.created", handler },
          ],
        }),
      ]),
    ).toEqual([]);
    const problems = validateManifests([
      emitter,
      manifest({
        descriptor: makeDescriptor("pets"),
        consumes: [
          { event: "lists.list.borrada", handler },
          { event: "core.member.left", handler },
          { event: "core.member.left", handler },
        ],
      }),
    ]).join("\n");
    expect(problems).toContain("pets: consume un evento que nadie emite: lists.list.borrada");
    expect(problems).toContain("pets: consume dos veces el mismo evento: core.member.left");
  });

  it("RF-NUC-134: un módulo sin providers.export es un problema", () => {
    expect(validateManifests([manifest({ providers: {} })])).toEqual(["pets: falta providers.export (RF-NUC-134)"]);
  });

  it("RF-NUC-55 (replica sin providers.sync): exige providers.sync a los módulos replica y reserva providers.costs a expenses", () => {
    const problems = validateManifests([
      manifest({
        descriptor: makeDescriptor("pets", { offline: { level: "replica" } }),
        providers: { export: exporter, costs: async () => ({}) as never },
      }),
    ]);
    expect(problems.join("\n")).toContain("providers.sync");
    expect(problems.join("\n")).toContain("providers.costs");
    const costTargets = async () => ({ search: async () => [] });
    expect(validateManifests([manifest({ descriptor: makeDescriptor("pets"), providers: { export: exporter, costTargets } })]).join("\n")).toContain("providers.costTargets");
    expect(() => defineRegistry([manifest({ jobs: [{ name: "x", handler: async () => async () => {} }] })])).toThrow();
  });
});
