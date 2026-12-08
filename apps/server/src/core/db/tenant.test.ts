import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODULE_IDS } from "@fogarr/core/kernel";
import { scopeArgs } from "./tenant";
import { CATALOG_MODELS, TENANT_MODELS } from "./tenant-models";
import { cursorArgs, plainDateFromDb, plainDateToDb, toPage } from "./mapping";

describe("scopeArgs", () => {
  it("filtra por hogar las lecturas", () => {
    expect(scopeArgs("Expense", "findMany", undefined, "h1")).toEqual({ where: { householdId: "h1" } });
    expect(scopeArgs("Expense", "findMany", { where: { categoryId: "c1" }, take: 5 }, "h1")).toEqual({
      where: { AND: [{ categoryId: "c1" }, { householdId: "h1" }] },
      take: 5,
    });
  });

  it("un `where` del llamante no puede saltarse el hogar", () => {
    const scoped = scopeArgs("Expense", "findMany", { where: { householdId: "otro" } }, "h1");
    expect(scoped).toEqual({ where: { AND: [{ householdId: "otro" }, { householdId: "h1" }] } });
    expect(scopeArgs("Expense", "findUnique", { where: { id: "e1", householdId: "otro" } }, "h1")).toEqual({
      where: { id: "e1", householdId: "h1" },
    });
  });

  it("acota actualizaciones y borrados", () => {
    expect(scopeArgs("ListItem", "update", { where: { id: "i1" }, data: { isChecked: true } }, "h1")).toEqual({
      where: { id: "i1", householdId: "h1" },
      data: { isChecked: true },
    });
    expect(scopeArgs("ListItem", "deleteMany", { where: { listId: "l1" } }, "h1")).toEqual({
      where: { AND: [{ listId: "l1" }, { householdId: "h1" }] },
    });
  });

  it("fija el hogar al crear, aunque el llamante mande otro", () => {
    expect(scopeArgs("Pet", "create", { data: { name: "Lúa", householdId: "otro" } }, "h1")).toEqual({
      data: { name: "Lúa", householdId: "h1" },
    });
    expect(scopeArgs("Pet", "createMany", { data: [{ name: "Lúa" }, { name: "Xan" }] }, "h1")).toEqual({
      data: [
        { name: "Lúa", householdId: "h1" },
        { name: "Xan", householdId: "h1" },
      ],
    });
    expect(
      scopeArgs("Pet", "upsert", { where: { id: "p1" }, create: { name: "Lúa" }, update: { name: "Lúa" } }, "h1"),
    ).toEqual({
      where: { id: "p1", householdId: "h1" },
      create: { name: "Lúa", householdId: "h1" },
      update: { name: "Lúa" },
    });
  });

  it("los catálogos se leen con las filas de sistema y se escriben solo en el hogar", () => {
    expect(scopeArgs("ExpenseCategory", "findMany", undefined, "h1")).toEqual({
      where: { OR: [{ householdId: "h1" }, { householdId: null }] },
    });
    expect(scopeArgs("ExpenseCategory", "updateMany", { where: { key: "food" } }, "h1")).toEqual({
      where: { AND: [{ key: "food" }, { householdId: "h1" }] },
    });
  });

  it("no toca los modelos sin hogar y falla ante operaciones desconocidas", () => {
    expect(scopeArgs("User", "findMany", { where: { email: "a@b.c" } }, "h1")).toEqual({
      where: { email: "a@b.c" },
    });
    expect(() => scopeArgs("Expense", "operacionNueva", {}, "h1")).toThrow();
  });
});

// ---- Capa 4 (a) del aislamiento: el esquema Prisma cumple las convenciones de hogar.

interface ParsedModel {
  name: string;
  owner: string;
  table: string | undefined;
  householdId: "required" | "optional" | "missing";
  indexes: string[][];
}

function parseSchema(): ParsedModel[] {
  const dir = join(import.meta.dirname, "../../../prisma/schema");
  const models: ParsedModel[] = [];
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".prisma"))) {
    const owner = file.replace(".prisma", "");
    const source = readFileSync(join(dir, file), "utf8");
    for (const match of source.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)) {
      const body = match[2] ?? "";
      const field = /^\s+householdId\s+String(\?)?/m.exec(body);
      const indexes = [...body.matchAll(/@@(?:index|unique|id)\(\[([^\]]+)\]/g)].map((index) =>
        (index[1] ?? "").split(",").map((column) => column.trim().replace(/\(.*$/, "")),
      );
      models.push({
        name: match[1] ?? "",
        owner,
        table: /@@map\("([^"]+)"\)/.exec(body)?.[1],
        householdId: !field ? "missing" : field[1] ? "optional" : "required",
        indexes,
      });
    }
  }
  return models;
}

describe("esquema Prisma: convenciones de hogar", () => {
  const models = parseSchema();
  const moduleModels = models.filter((model) => (MODULE_IDS as readonly string[]).includes(model.owner));

  it("encuentra los modelos", () => {
    expect(models.length).toBeGreaterThan(20);
    expect(moduleModels.length).toBeGreaterThan(0);
  });

  it("toda tabla lleva el prefijo de su propietario", () => {
    for (const model of models) {
      expect(model.table, `${model.name} sin @@map`).toBeDefined();
      expect(model.table?.startsWith(`${model.owner}_`), `${model.name} → ${model.table}`).toBe(true);
    }
  });

  it("todo modelo de módulo tiene householdId NOT NULL (salvo catálogos) y un índice que empieza por él", () => {
    for (const model of moduleModels) {
      if (CATALOG_MODELS.has(model.name)) {
        expect(model.householdId, model.name).toBe("optional");
      } else {
        expect(model.householdId, model.name).toBe("required");
      }
      expect(
        model.indexes.some((columns) => columns[0] === "householdId"),
        `${model.name}: falta un índice que empiece por householdId`,
      ).toBe(true);
    }
  });

  it("la lista de modelos acotados coincide con el esquema", () => {
    const withHousehold = models.filter((model) => model.householdId === "required").map((model) => model.name);
    expect([...TENANT_MODELS].sort()).toEqual(withHousehold.sort());
    const optional = models.filter((model) => model.householdId === "optional").map((model) => model.name);
    expect([...CATALOG_MODELS].sort()).toEqual(optional.sort());
  });
});

describe("mapping", () => {
  it("convierte fechas civiles sin desplazar el día", () => {
    expect(plainDateFromDb(plainDateToDb("2026-12-07"))).toBe("2026-12-07");
    expect(plainDateFromDb(null)).toBeNull();
  });

  it("pagina por cursor pidiendo una fila de más", () => {
    expect(cursorArgs({ limit: 2 })).toEqual({ take: 3 });
    expect(cursorArgs({ limit: 2, cursor: "b" })).toEqual({ take: 3, cursor: { id: "b" }, skip: 1 });
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(toPage(rows, { limit: 2 }, (row) => row.id)).toEqual({ items: ["a", "b"], nextCursor: "b" });
    expect(toPage(rows, { limit: 3 }, (row) => row.id)).toEqual({ items: ["a", "b", "c"], nextCursor: null });
  });
});
