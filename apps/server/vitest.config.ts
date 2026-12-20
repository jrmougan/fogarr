import path from "node:path";
import { defineConfig } from "vitest/config";

const alias = { "@": path.resolve(import.meta.dirname, "src") };

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        // Pruebas unitarias: sin base de datos ni red.
        resolve: { alias },
        test: {
          name: "unit",
          environment: "node",
          include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
          exclude: ["**/*.int.test.ts", "node_modules/**", "dist/**"],
        },
      },
      {
        // Pruebas de integración: necesitan PostgreSQL (DATABASE_URL). `pnpm test:int`.
        resolve: { alias },
        test: {
          name: "integration",
          environment: "node",
          include: ["src/**/*.int.test.ts", "scripts/**/*.int.test.ts"],
          // Aplica las migraciones pendientes antes de la primera prueba (si hay DATABASE_URL).
          globalSetup: ["src/core/testing/integration.setup.ts"],
          // Toda base de datos recién creada lleva el guardián de la sincronización: una escritura
          // de una tabla replicada que no llame a `recordChange` no se puede confirmar.
          setupFiles: ["src/sync-guard.setup.ts"],
          fileParallelism: false,
          // Las conexiones de las pruebas confirman sin esperar al volcado del WAL a disco: con
          // la máquina cargada pasa de 100 ms por confirmación y las pruebas agotaban su plazo
          // esperando al disco. Es un ajuste de SESIÓN (`pg` lee `PGOPTIONS`, igual que `psql`
          // y `pg_dump`): no cambia la configuración de ninguna base de datos, tampoco la de
          // desarrollo a la que apunte `DATABASE_URL` en local. Solo se pierde la durabilidad
          // de las últimas transacciones si se cae el servidor de PostgreSQL, que ninguna
          // prueba comprueba; atomicidad, aislamiento, bloqueos y restricciones no cambian.
          env: { PGOPTIONS: [process.env["PGOPTIONS"], "-c synchronous_commit=off"].filter(Boolean).join(" ") },
        },
      },
    ],
  },
});
