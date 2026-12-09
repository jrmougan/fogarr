import { getMigrations } from "better-auth/db/migration";
import { afterAll, describe, expect, it } from "vitest";
import { toAuthEnv, loadEnv } from "@/core/config";
import { disconnectRootDb } from "@/core/db/root";
import { integrationDatabaseAvailable } from "@/core/testing/integration";
import { createAuth } from "./auth";

// Las tablas `core_user`, `core_session`, `core_account` y `core_verification` las crean las
// migraciones propias, no Better Auth. Esta prueba le pregunta a Better Auth (con su propio
// inspector de esquema) qué echaría en falta en la base de datos migrada: nada.

describe.skipIf(!integrationDatabaseAvailable())("esquema de Better Auth frente a las migraciones (PostgreSQL)", () => {
  afterAll(() => disconnectRootDb());

  it("a las tablas core_* no les falta ninguna tabla, columna ni índice de los que espera Better Auth", async () => {
    const auth = createAuth(
      toAuthEnv(
        loadEnv({
          DATABASE_URL: process.env["DATABASE_URL"],
          FOGARR_URL: "https://fogarr.test",
          FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        }),
      ),
    );
    const plan = await getMigrations(auth.options, { throwOnUnsafe: false });
    expect(plan.toBeCreated.map((table) => table.table)).toEqual([]);
    expect(plan.toBeAdded.map((table) => `${table.table}: ${Object.keys(table.fields).join(", ")}`)).toEqual([]);
    expect(plan.toBeAddedIndexes ?? []).toEqual([]);
    expect(plan.unsafeChanges ?? []).toEqual([]);
    expect(plan.schemaProblems ?? []).toEqual([]);
  });
});
