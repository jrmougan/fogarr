import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { LISTS_SYNC_SCHEMAS } from "@fogarr/module-lists/domain/types";
import { registry } from "./registry";

// Cobertura ESTÁTICA de la sincronización (RF-NUC-161): que nadie escriba una tabla replicada sin
// anotar el cambio. Es el aviso barato, sin base de datos; el que no se puede esquivar es el
// guardián de las pruebas de integración (`@/core/testing/sync-guard`).

const SRC = join(import.meta.dirname, "..");

/** Esquema de `data` de cada tipo, por módulo. Un módulo `replica` nuevo se añade aquí. */
const SCHEMAS: Readonly<Record<string, object>> = { lists: LISTS_SYNC_SCHEMAS };

/**
 * Ficheros que escriben sin anotar, con su motivo: solo funciones auxiliares, y quien las llama
 * sí tiene que anotar.
 */
const EXCEPTIONS: Readonly<Record<string, { functions: readonly string[]; reason: string }>> = {
  "modules/lists/server/lists.repo.ts": {
    functions: ["bumpRevision"],
    reason: "sube la revisión de la lista en mitad de la escritura de un elemento; anota quien la llama, al final y una sola vez",
  },
};

interface Source {
  path: string;
  text: string;
}

const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

/** Tablas de `tables` en las que escribe el fichero. */
function writtenTables(text: string, tables: ReadonlySet<string>): string[] {
  const writes = [...stripComments(text).matchAll(/\b(?:insertInto|updateTable|deleteFrom)\(\s*["'`](\w+)/g)].map((match) => match[1] as string);
  return [...new Set(writes.filter((table) => tables.has(table)))];
}

const records = (text: string) => /\brecordChanges?\(/.test(stripComments(text));
const exports = (text: string, name: string) => new RegExp(`\\bexport (?:async )?function ${name}\\(`).test(text);
const calls = (text: string, name: string) => new RegExp(`(?<!function )\\b${name}\\(`).test(stripComments(text));

function uncovered(sources: readonly Source[], tables: ReadonlySet<string>, exceptions = EXCEPTIONS): string[] {
  const problems: string[] = [];
  for (const { path, text } of sources) {
    const written = writtenTables(text, tables);
    if (written.length > 0 && !exceptions[path] && !records(text)) problems.push(`${path}: escribe ${written.join(", ")} sin recordChanges`);
  }
  for (const [file, { functions }] of Object.entries(exceptions)) {
    for (const name of functions) {
      for (const { path, text } of sources) if (path !== file && calls(text, name) && !records(text)) problems.push(`${path}: llama a ${name} sin recordChanges`);
    }
  }
  return problems;
}

const sources: Source[] = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
  .map((entry) => join(entry.parentPath, entry.name))
  .map((file) => ({ path: relative(SRC, file).replaceAll("\\", "/"), file }))
  .filter(({ path }) => !path.startsWith("core/testing/"))
  .map(({ path, file }) => ({ path, text: readFileSync(file, "utf8") }));

const replicated = (
  await Promise.all(registry.manifests.map(async (manifest) => ({ manifest, provider: await manifest.providers?.sync?.() })))
).flatMap(({ manifest, provider }) => (provider ? [{ manifest, provider }] : []));
const tables = new Set<string>(replicated.flatMap(({ provider }) => Object.values(provider.entities)));

describe("sincronización: cobertura de los módulos de nivel `replica`", () => {
  it("RF-NUC-161: cada proveedor declara su ámbito, un permiso que existe, tablas propias y el esquema de cada tipo", () => {
    expect(replicated.map(({ manifest }) => manifest.descriptor.id)).toContain("lists");
    for (const { manifest, provider } of replicated) {
      const { id, permissions } = manifest.descriptor;
      expect(provider.scope).toBe(id);
      expect(permissions.map((permission) => permission.key), id).toContain(provider.permission);
      const entityTables = Object.values(provider.entities);
      expect(entityTables.length, id).toBeGreaterThan(0);
      expect(new Set(entityTables).size, `${id}: una tabla por tipo`).toBe(entityTables.length);
      // Una tabla del núcleo puede viajar con un ámbito (las propuestas, RF-LIS-36): la escribe el núcleo.
      for (const table of entityTables.filter((name) => !name.startsWith("core_"))) expect(manifest.tables, `${id}: ${table}`).toContain(table);
      expect(Object.keys(SCHEMAS[id] ?? {}).sort(), `${id}: esquemas`).toEqual(Object.keys(provider.entities).sort());
    }
  });

  it("RF-NUC-161: todo fichero que escribe una tabla replicada anota los cambios", () => {
    // Si la búsqueda dejara de encontrar los servicios de Listas, la prueba no probaría nada.
    const writers = sources.filter(({ text }) => writtenTables(text, tables).length > 0).map(({ path }) => path);
    expect(writers).toEqual(expect.arrayContaining(["modules/lists/server/items.service.ts", "modules/lists/server/lists.service.ts", "modules/lists/server/on-member-left.ts"]));
    expect(uncovered(sources, tables)).toEqual([]);
  });

  it("las excepciones siguen haciendo falta: el fichero existe, escribe, y es de donde salen esas funciones", () => {
    for (const [path, { functions, reason }] of Object.entries(EXCEPTIONS)) {
      const source = sources.find((candidate) => candidate.path === path);
      expect(source, path).toBeDefined();
      expect(writtenTables(source?.text ?? "", tables), path).not.toEqual([]);
      expect(reason).not.toBe("");
      for (const name of functions) {
        expect(exports(source?.text ?? "", name), `${path}: ${name}`).toBe(true);
        expect(sources.some((other) => other.path !== path && calls(other.text, name)), `nadie llama a ${name}`).toBe(true);
      }
    }
  });

  it("detecta una escritura sin anotar, también si solo la menciona un comentario o si pasa por una función exceptuada", () => {
    const bad = (text: string) => uncovered([{ path: "modules/x/server/x.ts", text }], new Set(["lists_item"]));
    expect(bad(`await tx.insertInto("lists_item").values(row).execute();`)).toEqual(["modules/x/server/x.ts: escribe lists_item sin recordChanges"]);
    expect(bad(`await tx\n  .updateTable(\n    'lists_item as i')`)).toHaveLength(1);
    expect(bad(`// recordChanges(tx, ctx, [])\n/* recordChange(tx) */\nawait tx.deleteFrom("lists_item").execute();`)).toHaveLength(1);
    expect(bad(`await bumpRevision(tx, list.id);`)).toEqual(["modules/x/server/x.ts: llama a bumpRevision sin recordChanges"]);
    // Anotada, de otra tabla o solo leída: nada que decir.
    expect(bad(`await tx.deleteFrom("lists_item").execute();\nawait recordChanges(tx, ctx, changes);`)).toEqual([]);
    expect(bad(`await tx.insertInto("pets_pet").execute();\nawait tx.selectFrom("lists_item").execute();`)).toEqual([]);
  });
});
