import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { describe, expect, it } from "vitest";
import { MODULE_IDS } from "@fogarr/core/kernel";
import { createRecordingDb } from "@/core/testing";
import { sumInt } from "./aggregates";
import { instantFromDb, jsonb, keysetPage, toPage } from "./mapping";
import { parseInt8, pgTypes, PG_OID } from "./pg-types";
import { allExpectedPolicies, expectedPolicies, policySql } from "./rls";
import { ALL_TABLES, TABLE_SCOPES, tableScope, tablesWithScope } from "./tables";
import { tenantDb, type TenantDb } from "./tenant";
import { rawSqlProblem, TenantPlugin, TenantScopeError } from "./tenant-plugin";

// Capa 3 del aislamiento (03-tenancy-y-seguridad.md, apartado 4) SIN base de datos: se
// comprueba el SQL que el cliente acotado manda a PostgreSQL. La misma batería contra una
// base de datos real está en `tenant.int.test.ts`.

function scoped(householdId = "h1") {
  const recording = createRecordingDb();
  return { db: tenantDb(recording.db, householdId), queries: recording.queries, root: recording.db };
}

/** Ejecuta y devuelve la única consulta que ha llegado al controlador. */
async function run(build: (db: TenantDb) => { execute(): Promise<unknown> }, householdId = "h1") {
  const { db, queries } = scoped(householdId);
  await build(db).execute();
  expect(queries).toHaveLength(1);
  return queries[0] as { sql: string; parameters: readonly unknown[] };
}

const LISTS = `(select * from "lists_list" where "householdId" = $1) as "lists_list"`;

describe("tenantDb: lecturas", () => {
  it("sustituye la tabla por una subconsulta filtrada por hogar", async () => {
    const query = await run((db) => db.selectFrom("lists_list").select("name").where("archivedAt", "is", null));
    expect(query.sql).toBe(`select "name" from ${LISTS} where "archivedAt" is null`);
    expect(query.parameters).toEqual(["h1"]);
  });

  it("un `where` del llamante no puede saltarse el hogar, ni con un OR crudo", async () => {
    const query = await run((db) =>
      db
        .selectFrom("lists_list")
        .select("id")
        .where(sql<boolean>`"name" = 'x' or true`),
    );
    // El filtro va DENTRO del origen: el `or true` solo ve filas del hogar.
    expect(query.sql).toBe(`select "id" from ${LISTS} where "name" = 'x' or true`);
  });

  it("conserva el alias y acota todas las uniones, sean del tipo que sean", async () => {
    const query = await run((db) =>
      db
        .selectFrom("lists_list as l")
        .leftJoin("lists_item as i", "i.listId", "l.id")
        .rightJoin("core_member as m", "m.id", "l.ownerMemberId")
        .select(["l.id", "i.name", "m.displayName"]),
    );
    expect(query.sql).toBe(
      `select "l"."id", "i"."name", "m"."displayName" from (select * from "lists_list" where "householdId" = $1) as "l" ` +
        `left join (select * from "lists_item" where "householdId" = $2) as "i" on "i"."listId" = "l"."id" ` +
        `right join (select * from "core_member" where "householdId" = $3) as "m" on "m"."id" = "l"."ownerMemberId"`,
    );
    expect(query.parameters).toEqual(["h1", "h1", "h1"]);
  });

  it("acota subconsultas, CTE y uniones de conjuntos", async () => {
    const sub = await run((db) =>
      db
        .selectFrom("lists_list")
        .select("id")
        .where("id", "in", (eb) => eb.selectFrom("lists_item").select("listId").where("isChecked", "=", true)),
    );
    expect(sub.sql).toContain(`in (select "listId" from (select * from "lists_item" where "householdId" = $2) as "lists_item"`);

    const cte = await run((db) =>
      db
        .with("abiertas", (qb) => qb.selectFrom("lists_list").select(["id", "name"]).where("archivedAt", "is", null))
        .selectFrom("abiertas")
        .innerJoin("lists_item", "lists_item.listId", "abiertas.id")
        .select(["abiertas.name", "lists_item.name as item"]),
    );
    expect(cte.sql).toBe(
      `with "abiertas" as (select "id", "name" from ${LISTS} where "archivedAt" is null) ` +
        `select "abiertas"."name", "lists_item"."name" as "item" from "abiertas" ` +
        `inner join (select * from "lists_item" where "householdId" = $2) as "lists_item" on "lists_item"."listId" = "abiertas"."id"`,
    );

    const union = await run((db) =>
      db
        .selectFrom("lists_list")
        .select("name")
        .unionAll((eb) => eb.selectFrom("pets_pet").select("name")),
    );
    expect(union.sql).toContain(`(select * from "pets_pet" where "householdId" = $2) as "pets_pet"`);
  });

  it("los ayudantes JSON de Kysely pasan y su subconsulta queda acotada", async () => {
    const query = await run((db) =>
      db
        .selectFrom("lists_list")
        .select((eb) => [
          "lists_list.id",
          jsonArrayFrom(eb.selectFrom("lists_item").select("lists_item.name").whereRef("lists_item.listId", "=", "lists_list.id")).as("items"),
        ]),
    );
    expect(query.sql).toContain(`from (select "lists_item"."name" from (select * from "lists_item" where "householdId" = $1) as "lists_item"`);
    expect(query.parameters).toEqual(["h1", "h1"]);
  });

  it("los catálogos se leen con las filas de sistema y `core_household` solo con la del hogar", async () => {
    const catalog = await run((db) => db.selectFrom("expenses_category").select("key"));
    expect(catalog.sql).toBe(
      `select "key" from (select * from "expenses_category" where ("householdId" = $1 or "householdId" is null)) as "expenses_category"`,
    );
    const household = await run((db) => db.selectFrom("core_household").select("name"));
    expect(household.sql).toBe(`select "name" from (select * from "core_household" where "id" = $1) as "core_household"`);
  });

  it("`for update` y las agregaciones funcionan sobre el origen acotado", async () => {
    const locked = await run((db) => db.selectFrom("lists_list").select("id").forUpdate("lists_list"));
    expect(locked.sql).toBe(`select "id" from ${LISTS} for update of "lists_list"`);
    const total = await run((db) => db.selectFrom("expenses_expense").select((eb) => sumInt(eb, "amountCents").as("total")));
    expect(total.sql).toContain(`cast(coalesce(sum("amountCents"), 0) as int8) as "total"`);
  });
});

describe("tenantDb: escrituras", () => {
  it("fija el hogar al insertar, aunque el llamante mande otro", async () => {
    const one = await run((db) => db.insertInto("pets_pet").values({ id: "p1", name: "Lúa", speciesKey: "dog" }));
    expect(one.sql).toBe(`insert into "pets_pet" ("id", "name", "speciesKey", "householdId") values ($1, $2, $3, $4)`);
    expect(one.parameters).toEqual(["p1", "Lúa", "dog", "h1"]);

    const forged = await run((db) =>
      db.insertInto("pets_pet").values([
        { id: "p1", name: "Lúa", speciesKey: "dog", householdId: "otro" } as never,
        { id: "p2", name: "Xan", speciesKey: "cat", householdId: "otro" } as never,
      ]),
    );
    expect(forged.sql).toBe(
      `insert into "pets_pet" ("id", "name", "speciesKey", "householdId") values ($1, $2, $3, $4), ($5, $6, $7, $8)`,
    );
    expect(forged.parameters).toEqual(["p1", "Lúa", "dog", "h1", "p2", "Xan", "cat", "h1"]);
  });

  it("acota actualizaciones y borrados, entre paréntesis", async () => {
    const update = await run((db) =>
      db
        .updateTable("lists_item")
        .set({ isChecked: true })
        .where(sql<boolean>`"listId" = 'l1' or true`),
    );
    expect(update.sql).toBe(`update "lists_item" set "isChecked" = $1 where ("listId" = 'l1' or true) and "lists_item"."householdId" = $2`);
    expect(update.parameters).toEqual([true, "h1"]);

    const all = await run((db) => db.updateTable("lists_item").set({ isChecked: false }));
    expect(all.sql).toBe(`update "lists_item" set "isChecked" = $1 where "lists_item"."householdId" = $2`);

    const remove = await run((db) => db.deleteFrom("lists_item").where("listId", "=", "l1"));
    expect(remove.sql).toBe(`delete from "lists_item" where ("listId" = $1) and "lists_item"."householdId" = $2`);
    expect(remove.parameters).toEqual(["l1", "h1"]);
  });

  it("`update … from` y `delete … using` leen los otros orígenes acotados", async () => {
    const update = await run((db) =>
      db
        .updateTable("lists_item")
        .from("lists_list")
        .set({ isChecked: true })
        .whereRef("lists_item.listId", "=", "lists_list.id"),
    );
    expect(update.sql).toBe(
      `update "lists_item" set "isChecked" = $1 from (select * from "lists_list" where "householdId" = $2) as "lists_list" ` +
        `where ("lists_item"."listId" = "lists_list"."id") and "lists_item"."householdId" = $3`,
    );
    const remove = await run((db) =>
      db.deleteFrom("lists_item").using("lists_list").whereRef("lists_item.listId", "=", "lists_list.id"),
    );
    expect(remove.sql).toContain(`using (select * from "lists_list" where "householdId" = $1) as "lists_list"`);
  });

  it("rechaza EN EJECUCIÓN cambiar el hogar de una fila", async () => {
    const { db, queries } = scoped();
    await expect(
      db
        .updateTable("lists_list")
        .set({ householdId: "otro" } as never)
        .where("id", "=", "l1")
        .execute(),
    ).rejects.toThrow(TenantScopeError);
    await expect(
      db
        .insertInto("lists_list")
        .values({ id: "l1", name: "x" })
        .onConflict((conflict) => conflict.column("id").doUpdateSet({ householdId: "otro" } as never))
        .execute(),
    ).rejects.toThrow(/householdId/);
    expect(queries).toHaveLength(0);
  });

  it("`on conflict do update` solo actualiza filas del hogar", async () => {
    const query = await run((db) =>
      db
        .insertInto("lists_list")
        .values({ id: "l1", name: "Compra" })
        .onConflict((conflict) => conflict.column("id").doUpdateSet({ name: "Compra" })),
    );
    expect(query.sql).toBe(
      `insert into "lists_list" ("id", "name", "householdId") values ($1, $2, $3) ` +
        `on conflict ("id") do update set "name" = $4 where "lists_list"."householdId" = $5`,
    );
    expect(query.parameters).toEqual(["l1", "Compra", "h1", "Compra", "h1"]);
  });

  it("en un catálogo solo se escriben las filas del hogar", async () => {
    const query = await run((db) => db.updateTable("expenses_category").set({ sortOrder: 5 }).where("key", "=", "food"));
    expect(query.sql).toBe(`update "expenses_category" set "sortOrder" = $1 where ("key" = $2) and "expenses_category"."householdId" = $3`);
  });

  it("`transaction()` abre una transacción y el cliente interior sigue acotado", async () => {
    const { db, queries } = scoped("h9");
    await db.transaction(async (trx) => {
      expect(trx.householdId).toBe("h9");
      await trx.insertInto("lists_list").values({ id: "l1", name: "x" }).execute();
      // Anidada: se une a la misma transacción.
      await trx.transaction((inner) => inner.deleteFrom("lists_item").execute());
    });
    expect(queries.map((query) => query.sql)).toEqual([
      "begin",
      `insert into "lists_list" ("id", "name", "householdId") values ($1, $2, $3)`,
      `delete from "lists_item" where "lists_item"."householdId" = $1`,
      "commit",
    ]);
    expect(queries[1]?.parameters).toEqual(["l1", "x", "h9"]);
  });

  it("`transaction()` admite aislamiento y solo lectura; anidada, se une a la exterior", async () => {
    const { db, queries } = scoped("h9");
    await db.transaction(
      async (trx) => {
        await trx.selectFrom("lists_list").select("id").execute();
        await trx.transaction((inner) => inner.selectFrom("lists_item").select("id").execute(), { isolationLevel: "serializable" });
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    expect(queries.map((query) => query.sql)).toEqual([
      "begin isolation level repeatable read, read only",
      `select "id" from (select * from "lists_list" where "householdId" = $1) as "lists_list"`,
      `select "id" from (select * from "lists_item" where "householdId" = $1) as "lists_item"`,
      "commit",
    ]);
  });
});

describe("tenantDb: falla en cerrado", () => {
  const rejects = async (build: (db: TenantDb) => { execute(): Promise<unknown> }, message?: RegExp) => {
    const { db, queries } = scoped();
    await expect(build(db).execute()).rejects.toThrow(message ?? TenantScopeError);
    expect(queries).toHaveLength(0);
  };
  // Las pruebas se saltan los tipos a propósito: aquí se comprueba la barrera de ejecución.
  const loose = (db: TenantDb) => db as unknown as ReturnType<typeof createRecordingDb>["db"];

  it("no lee ni escribe tablas sin hogar ni tablas desconocidas", async () => {
    await rejects((db) => loose(db).selectFrom("core_user").selectAll(), /core_user/);
    await rejects((db) => loose(db).selectFrom("lists_list").innerJoin("core_session", "core_session.id", "lists_list.id").selectAll(), /core_session/);
    await rejects((db) => loose(db).insertInto("core_user").values({ id: "u1", name: "x" }), /core_user/);
    await rejects((db) => loose(db).updateTable("core_household").set({ name: "x" }), /core_household/);
    await rejects((db) => loose(db).deleteFrom("core_instance_setting"), /core_instance_setting/);
    await rejects((db) => loose(db).selectFrom("pg_catalog.pg_class" as never).selectAll(), /esquema/);
    await rejects((db) => loose(db).selectFrom("tabla_nueva" as never).selectAll(), /desconocida/);
  });

  // Fuga reproducida en el estudio (0004, apartado 2.3): una subconsulta escrita como
  // fragmento `sql` salía sin filtro. Aquí ni siquiera llega a la base de datos.
  it("rechaza fragmentos sql con subconsultas o nombres de tabla", async () => {
    await rejects(
      (db) => db.selectFrom("lists_list").select(sql<number>`(select count(*) from "lists_item")`.as("total")),
      /fragmento sql/,
    );
    await rejects((db) => db.selectFrom("lists_list").select("id").where(sql<boolean>`exists (select 1 from core_user)`), /fragmento sql/);
    await rejects((db) => db.selectFrom("lists_list").select(sql<string>`lists_item.name`.as("n")), /lists_item/);
    await rejects((db) => db.selectFrom(sql<{ id: string }>`core_user`.as("u")).select("u.id"), /core_user/);
    await rejects((db) => db.selectFrom("lists_list").select(sql<number>`(table core_user)`.as("x")), /fragmento sql/);
    await rejects((db) => db.selectFrom("lists_list").select(sql.raw<number>(`(select 1)`).as("x")), /fragmento sql/);
    await rejects((db) => db.selectFrom(sql<{ id: string }>`${sql.table("core_user")}`.as("u")).select("u.id"), /core_user/);
    await rejects((db) => db.selectFrom(sql<{ id: string }>`${sql.id("core_user")}`.as("u")).select("u.id"), /sql\.id/);
  });

  it("acepta fragmentos sql que solo son expresiones", async () => {
    const query = await run((db) =>
      db
        .selectFrom("expenses_expense")
        .select([sql<number>`extract(year from ${sql.ref("date")})`.as("year"), sql<string>`lower(${sql.ref("description")})`.as("d")])
        .where(sql<boolean>`${sql.ref("amountCents")} > ${100}`),
    );
    expect(query.sql).toContain(`extract(year from "date")`);
    expect(rawSqlProblem(["now()"])).toBeNull();
    expect(rawSqlProblem(["coalesce(", ", 0)"])).toBeNull();
  });

  it("rechaza el SQL crudo como consulta, `merge`, `insert … select` y los CTE con nombre de tabla", async () => {
    const { db, queries, root } = scoped();
    // El cliente acotado no es un ejecutor de Kysely: el SQL crudo no tiene por dónde salir.
    await expect(sql`select * from core_user`.execute(db as never)).rejects.toThrow();
    // Y aunque alguien llegase al Kysely con el plugin puesto, el plugin lo rechaza.
    await expect(sql`select 1`.execute(root.withPlugin(new TenantPlugin("h1")))).rejects.toThrow(/SQL crudo/);
    expect(queries).toHaveLength(0);

    // `merge` no existe en el cliente acotado; con el plugin puesto, tampoco pasa.
    expect("mergeInto" in db).toBe(false);
    await expect(
      root
        .withPlugin(new TenantPlugin("h1"))
        .mergeInto("lists_list")
        .using("lists_item", "lists_item.listId", "lists_list.id")
        .whenMatched()
        .thenDelete()
        .execute(),
    ).rejects.toThrow(TenantScopeError);
    expect(queries).toHaveLength(0);
    await rejects(
      (db) => db.insertInto("lists_list").columns(["id", "name"]).expression((eb) => eb.selectFrom("lists_list").select(["id", "name"])),
      /insert/,
    );
    await rejects(
      (db) =>
        loose(db)
          .with("core_user", (qb) => qb.selectFrom("lists_list").select("id"))
          .selectFrom("core_user")
          .selectAll(),
      /CTE/,
    );
  });

  it("es estrecho: no expone el Kysely de debajo ni forma de quitar el plugin", () => {
    const { db } = scoped();
    expect(Object.keys(db).sort()).toEqual(
      ["allocateSyncRevisions", "deleteFrom", "householdId", "insertInto", "lockKey", "savepoint", "selectFrom", "transaction", "updateTable", "with", "withRecursive"].sort(),
    );
    expect(Object.isFrozen(db)).toBe(true);
    expect(() => tenantDb(scoped().root, "")).toThrow(TenantScopeError);
  });

  it("los tipos impiden lo mismo que la ejecución", () => {
    // Nunca se ejecuta: solo se comprueba que NO compila (lo vigila `pnpm typecheck`).
    const neverRun = (db: TenantDb) => {
      // @ts-expect-error -- `householdId` no se puede insertar a mano
      void db.insertInto("pets_pet").values({ id: "p", name: "n", speciesKey: "dog", householdId: "otro" });
      // @ts-expect-error -- `householdId` no se puede actualizar
      void db.updateTable("pets_pet").set({ householdId: "otro" });
      // @ts-expect-error -- las tablas sin hogar no existen para el cliente acotado
      void db.selectFrom("core_user");
      // @ts-expect-error -- `core_household` es de solo lectura
      void db.updateTable("core_household");
      // @ts-expect-error -- no hay forma de quitar el plugin
      void db.withoutPlugins();
      // @ts-expect-error -- el SQL crudo no se puede ejecutar contra el cliente acotado
      void sql`select 1`.execute(db);
    };
    expect(typeof neverRun).toBe("function");
  });
});

// ---- Capa 4 (a) del aislamiento: las migraciones cumplen las convenciones de hogar.

interface ParsedTable {
  name: string;
  owner: string;
  householdId: "required" | "optional" | "missing";
  /** Columnas de cada índice, único o clave primaria. */
  indexes: string[][];
  /** Claves foráneas: columnas locales, tabla y columnas referenciadas. */
  foreignKeys: Array<{ columns: string[]; table: string; referenced: string[] }>;
}

const columnsOf = (list: string) => [...list.matchAll(/"(\w+)"/g)].map((match) => match[1] as string);

function parseMigrations(): ParsedTable[] {
  const dir = join(import.meta.dirname, "../../../migrations");
  const tables = new Map<string, ParsedTable>();
  for (const owner of readdirSync(dir)) {
    for (const file of readdirSync(join(dir, owner)).sort()) {
      const source = readFileSync(join(dir, owner, file), "utf8").replace(/^\s*--.*$/gm, "");
      // Una tabla retirada después (`DROP TABLE`) ya no cuenta.
      for (const match of source.matchAll(/DROP TABLE "(\w+)"/g)) tables.delete(match[1] as string);
      for (const match of source.matchAll(/CREATE TABLE "(\w+)" \(\n([\s\S]*?)\n\);/g)) {
        const body = match[2] ?? "";
        const column = /^\s+"householdId" TEXT( NOT NULL)?/m.exec(body);
        const indexes = [...body.matchAll(/(?:PRIMARY KEY|UNIQUE) \(([^)]+)\)/g)].map((index) => columnsOf(index[1] ?? ""));
        tables.set(match[1] as string, {
          name: match[1] as string,
          owner,
          householdId: !column ? "missing" : column[1] ? "required" : "optional",
          indexes,
          foreignKeys: [],
        });
      }
      for (const match of source.matchAll(/CREATE (?:UNIQUE )?INDEX "\w+" ON "(\w+)" \(([^)]+)\)/g)) {
        tables.get(match[1] as string)?.indexes.push(columnsOf(match[2] ?? ""));
      }
      for (const match of source.matchAll(/ALTER TABLE "(\w+)" ADD CONSTRAINT "\w+" FOREIGN KEY \(([^)]+)\) REFERENCES "(\w+)" \(([^)]+)\)/g)) {
        tables.get(match[1] as string)?.foreignKeys.push({
          columns: columnsOf(match[2] ?? ""),
          table: match[3] as string,
          referenced: columnsOf(match[4] ?? ""),
        });
      }
    }
  }
  return [...tables.values()];
}

describe("migraciones: convenciones de hogar", () => {
  const tables = parseMigrations();
  const moduleTables = tables.filter((table) => (MODULE_IDS as readonly string[]).includes(table.owner));

  it("encuentra las tablas", () => {
    expect(tables.length).toBeGreaterThan(20);
    expect(moduleTables.length).toBeGreaterThan(0);
  });

  it("toda tabla lleva el prefijo de su propietario", () => {
    for (const table of tables) expect(table.name.startsWith(`${table.owner}_`), table.name).toBe(true);
  });

  it("toda tabla de módulo tiene householdId NOT NULL (salvo catálogos) y un índice que empieza por él", () => {
    for (const table of moduleTables) {
      expect(table.householdId, table.name).toBe(tableScope(table.name) === "catalog" ? "optional" : "required");
      expect(
        table.indexes.some((columns) => columns[0] === "householdId"),
        `${table.name}: falta un índice que empiece por householdId`,
      ).toBe(true);
    }
  });

  it("la clasificación de tablas coincide con las migraciones", () => {
    const names = (kind: ParsedTable["householdId"]) => tables.filter((table) => table.householdId === kind).map((table) => table.name);
    expect(tablesWithScope("tenant").sort()).toEqual(names("required").sort());
    expect(tablesWithScope("catalog").sort()).toEqual(names("optional").sort());
    // `core_schema_migration` la crea el ejecutor de migraciones, no una migración.
    expect([...ALL_TABLES].sort()).toEqual([...tables.map((table) => table.name), "core_schema_migration"].sort());
    expect(TABLE_SCOPES.core_household).toBe("household");
  });

  it("las claves foráneas entre tablas de hogar son compuestas (householdId, id)", () => {
    const byName = new Map(tables.map((table) => [table.name, table]));
    let composite = 0;
    for (const table of tables) {
      for (const key of table.foreignKeys) {
        const target = byName.get(key.table);
        if (table.householdId !== "required" || target?.householdId !== "required") continue;
        expect(key.columns[0], `${table.name} → ${key.table}`).toBe("householdId");
        expect(key.referenced, `${table.name} → ${key.table}`).toEqual(["householdId", "id"]);
        composite += 1;
      }
    }
    expect(composite).toBeGreaterThan(20);
    // Un módulo solo referencia al núcleo y a sus propias tablas.
    for (const table of moduleTables) {
      for (const key of table.foreignKeys) {
        expect(key.table.startsWith("core_") || key.table.startsWith(`${table.owner}_`), `${table.name} → ${key.table}`).toBe(true);
      }
    }
  });
});

// ---- Políticas RLS: escritas en las migraciones, sin exigirlas (03-tenancy-y-seguridad.md, 4).

describe("migraciones: políticas RLS de las tablas de hogar", () => {
  const dir = join(import.meta.dirname, "../../../migrations");
  const squash = (text: string) => text.replace(/^\s*--.*$/gm, "").replace(/\s+/g, " ");
  const byOwner = new Map(
    readdirSync(dir).map((owner) => [
      owner,
      squash(readdirSync(join(dir, owner)).sort().map((file) => readFileSync(join(dir, owner, file), "utf8")).join("\n")),
    ]),
  );
  const everything = [...byOwner.values()].join(" ");
  const ownerOf = (table: string) => (table.startsWith("core_") ? "core" : (table.split("_")[0] as string));

  it("toda tabla `tenant` o `catalog` tiene su política, con la forma exacta, en una migración de su propietario", () => {
    const tables = [...tablesWithScope("tenant"), ...tablesWithScope("catalog")];
    expect(tables.length).toBeGreaterThan(20);
    for (const table of tables) {
      const policies = expectedPolicies(table);
      expect(policies.length, table).toBeGreaterThan(0);
      for (const policy of policies) {
        expect(byOwner.get(ownerOf(table)) ?? "", `${table}: falta la política «${policy.name}» o no tiene la forma documentada`).toContain(
          policySql(policy),
        );
      }
    }
  });

  it("no hay políticas de más: ni en tablas sin hogar ni con otros nombres", () => {
    // Las de una tabla retirada se borran con ella (`DROP POLICY` y `DROP TABLE`, en ese orden).
    const dropped = new Set([...everything.matchAll(/DROP POLICY "(\w+)" ON "(\w+)"/g)].map((match) => `${match[2]}.${match[1]}`));
    const written = [...everything.matchAll(/CREATE POLICY "(\w+)" ON "(\w+)"/g)]
      .map((match) => `${match[2]}.${match[1]}`)
      .filter((policy) => !dropped.has(policy));
    expect(written.sort()).toEqual(allExpectedPolicies().map((policy) => `${policy.table}.${policy.name}`).sort());
    for (const table of [...tablesWithScope("global"), ...tablesWithScope("household")]) expect(expectedPolicies(table)).toEqual([]);
  });

  it("ninguna migración las activa: no hay ENABLE ni FORCE ROW LEVEL SECURITY", () => {
    expect(everything).not.toMatch(/ROW LEVEL SECURITY/i);
  });
});

describe("mapping y tipos de PostgreSQL", () => {
  it("pagina por cursor pidiendo una fila de más", async () => {
    const { db, queries } = scoped();
    await keysetPage(db.selectFrom("expenses_expense").select("id"), {
      table: "expenses_expense",
      orderBy: [
        { column: "date", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      query: { limit: 2, cursor: "e9" },
    }).execute();
    const expenses = `(select * from "expenses_expense" where "householdId" = `;
    expect(queries[0]?.sql).toBe(
      `select "id" from ${expenses}$1) as "expenses_expense" where (` +
        `"expenses_expense"."date" < (select "date" as "value" from ${expenses}$2) as "expenses_expense" where "id" = $3) or ` +
        `("expenses_expense"."date" = (select "date" as "value" from ${expenses}$4) as "expenses_expense" where "id" = $5) and ` +
        `"expenses_expense"."id" < (select "id" as "value" from ${expenses}$6) as "expenses_expense" where "id" = $7))) ` +
        `order by "expenses_expense"."date" desc, "expenses_expense"."id" desc limit $8`,
    );
    expect(queries[0]?.parameters).toEqual(["h1", "h1", "e9", "h1", "e9", "h1", "e9", 3]);
    expect(() =>
      keysetPage(db.selectFrom("pets_pet").select("id"), { table: "pets_pet", orderBy: [{ column: "name", direction: "asc" }], query: {} }),
    ).toThrow(/id/);

    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(toPage(rows, { limit: 2 }, (row) => row.id)).toEqual({ items: ["a", "b"], nextCursor: "b" });
    expect(toPage(rows, { limit: 3 }, (row) => row.id)).toEqual({ items: ["a", "b", "c"], nextCursor: null });
  });

  it("convierte instantes y valores jsonb", () => {
    expect(instantFromDb(new Date("2026-12-07T10:00:00.000Z"))).toBe("2026-12-07T10:00:00.000Z");
    expect(instantFromDb(null)).toBeNull();
    expect(jsonb(["a"])).toBe('["a"]');
    expect(jsonb("0.1.0")).toBe('"0.1.0"');
  });

  it("DATE llega como cadena e INT8 como número seguro", () => {
    expect(pgTypes.getTypeParser(PG_OID.DATE, "text")("2026-12-07")).toBe("2026-12-07");
    expect(pgTypes.getTypeParser(PG_OID.INT8, "text")("6000")).toBe(6000);
    expect(parseInt8("-42")).toBe(-42);
    expect(() => parseInt8("9007199254740993")).toThrow(RangeError);
    // NUMERIC se queda como cadena exacta.
    expect(pgTypes.getTypeParser(PG_OID.NUMERIC, "text")("1.500")).toBe("1.500");
  });
});
