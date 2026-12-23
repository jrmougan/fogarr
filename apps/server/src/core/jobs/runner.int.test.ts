import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "@/core/db/root";
import type { JobDef, JobRun } from "@/core/kernel";
import { integrationDatabaseAvailable, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { defineJob } from "./define";
import { createJobRunner, type JobRunner, type JobRunnerOptions } from "./runner";

// La cola de trabajos contra PostgreSQL REAL y pg-boss de verdad: lo que se promete de
// fiabilidad (reintentos, dos procesos, parada, arranque en frío, cola caída y registros) se
// comprueba aquí mirando la base de datos, no con dobles.

interface LogLine {
  level: "info" | "warn" | "error";
  payload: object;
  message: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`no ha ocurrido a tiempo: ${what}`);
    await sleep(100);
  }
}

describe.skipIf(!integrationDatabaseAvailable())("cola de trabajos (pg-boss sobre PostgreSQL)", () => {
  let database: FreshDatabase;
  let admin: DatabaseHandle;
  const opened: Array<{ runner: JobRunner; handle: DatabaseHandle }> = [];

  /** Un «proceso»: su propio `Pool` contra la misma base de datos y su propio ejecutor. */
  function instance(jobs: JobDef[], overrides: Partial<JobRunnerOptions> = {}) {
    const handle = createDatabase(database.url);
    const logs: LogLine[] = [];
    const log = (level: LogLine["level"]) => (payload: object, message: string) => void logs.push({ level, payload, message });
    const runner = createJobRunner({
      jobs,
      pool: () => ({ query: (text, values) => handle.pool.query(text, values) }),
      logger: { info: log("info"), warn: log("warn"), error: log("error") },
      pollingIntervalSeconds: 0.5,
      cronMonitorIntervalSeconds: 1,
      startRetryMs: 300,
      stopTimeoutMs: 2000,
      ...overrides,
    });
    opened.push({ runner, handle });
    return { runner, logs, handle };
  }

  const rows = async <T>(sql: string, values: unknown[] = []) => (await admin.pool.query(sql, values)).rows as T[];
  const jobsOf = (name: string) => rows<{ state: string; retry_count: number }>('SELECT state::text, retry_count FROM pgboss.job WHERE name = $1 ORDER BY created_on', [name]);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_jobs");
    admin = createDatabase(database.url);
  });

  afterEach(async () => {
    for (const { runner, handle } of opened.splice(0)) {
      await runner.stop();
      await handle.db.destroy();
    }
  });

  afterAll(async () => {
    await admin?.db.destroy();
    await database?.drop();
  });

  it("arranca con la base recién migrada y sin el esquema de pg-boss: lo instala él, sin tocar las tablas ni las migraciones de fogarr", async () => {
    const snapshot = async () => ({
      schemas: (await rows<{ nspname: string }>("SELECT nspname FROM pg_namespace WHERE nspname = 'pgboss'")).length,
      tables: (await rows<{ n: number }>("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'"))[0]?.n,
      migrations: (await rows<{ n: number }>('SELECT count(*)::int AS n FROM "core_schema_migration"'))[0]?.n,
    });
    const before = await snapshot();
    expect(before.schemas).toBe(0);
    expect(before.tables).toBeGreaterThan(20);

    const first = instance([defineJob({ name: "test.cold.start", handler: async () => async () => {} })]);
    await first.runner.start();
    expect(first.runner.status()).toBe("running");
    const after = await snapshot();
    expect(after).toEqual({ ...before, schemas: 1 });
    // Nada de pg-boss en `public`: los tipos generados (`db:types`) no cambian.
    expect(await rows("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename ILIKE '%boss%'")).toEqual([]);

    // Un segundo proceso encuentra el esquema ya instalado y arranca igual.
    const second = instance([defineJob({ name: "test.cold.start", handler: async () => async () => {} })]);
    await second.runner.start();
    expect(second.runner.status()).toBe("running");
  });

  it("RNF-NUC-05 (reintentos): un trabajo que falla se reintenta, acaba registrado como fallido y no tumba el proceso ni la cola", async () => {
    const attempts: number[] = [];
    let healthy = 0;
    const { runner, logs } = instance([
      defineJob({
        name: "test.retry.always",
        retryLimit: 2,
        retryDelaySeconds: 0,
        handler: async () => async (_payload, run) => {
          attempts.push(run.attempt);
          throw new Error("fallo provocado");
        },
      }),
      defineJob({ name: "test.retry.other", handler: async () => async () => void (healthy += 1) }),
    ]);
    await runner.start();
    expect(await runner.enqueue("test.retry.always", { householdId: "hogar_1", nota: "NO-DEBE-SALIR-EN-EL-REGISTRO" })).toEqual(expect.any(String));
    await until(async () => (await jobsOf("test.retry.always"))[0]?.state === "failed", 20_000, "el trabajo queda como fallido");

    // Un intento más dos reintentos, y el estado final en la cola.
    expect(attempts).toEqual([1, 2, 3]);
    expect(await jobsOf("test.retry.always")).toEqual([{ state: "failed", retry_count: 2 }]);
    const failures = logs.filter((line) => line.message.startsWith("trabajo fallido"));
    expect(failures.map((line) => [line.level, line.message])).toEqual([
      ["warn", "trabajo fallido: se reintentará"],
      ["warn", "trabajo fallido: se reintentará"],
      ["error", "trabajo fallido: reintentos agotados"],
    ]);
    expect(failures[2]?.payload).toMatchObject({ job: "test.retry.always", attempt: 3, err: expect.objectContaining({ message: "fallo provocado" }) });

    // Los datos del trabajo no se registran: ni enteros ni en parte.
    expect(JSON.stringify(logs)).not.toContain("NO-DEBE-SALIR");
    expect(JSON.stringify(logs)).not.toContain("hogar_1");

    // La cola sigue viva: otro trabajo se ejecuta después.
    expect(runner.status()).toBe("running");
    await runner.enqueue("test.retry.other");
    await until(() => healthy === 1, 10_000, "otro trabajo se ejecuta tras el fallo");
  }, 40_000);

  it("un trabajo que falla una vez y luego funciona termina como completado en el segundo intento", async () => {
    const attempts: number[] = [];
    const received: unknown[] = [];
    const { runner } = instance([
      defineJob({
        name: "test.retry.once",
        retryDelaySeconds: 0,
        handler: async () => async (payload, run) => {
          attempts.push(run.attempt);
          received.push(payload);
          if (run.attempt === 1) throw new Error("fallo transitorio");
        },
      }),
    ]);
    await runner.start();
    await runner.enqueue("test.retry.once", { householdId: "hogar_2" });
    await until(async () => (await jobsOf("test.retry.once"))[0]?.state === "completed", 20_000, "el trabajo se completa");
    expect(attempts).toEqual([1, 2]);
    expect(received).toEqual([{ householdId: "hogar_2" }, { householdId: "hogar_2" }]);
  }, 30_000);

  it("RNF-NUC-05 (dos procesos): un trabajo programado no se ejecuta dos veces ni a la vez con dos instancias contra la misma base de datos", async () => {
    const runs: Array<{ by: string; at: number }> = [];
    let active = 0;
    let maxActive = 0;
    const scheduled = (by: string) =>
      defineJob({
        name: "test.cron.minute",
        cron: "* * * * *",
        handler: async () => async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          runs.push({ by, at: Date.now() });
          await sleep(1500);
          active -= 1;
        },
      });
    const a = instance([scheduled("a")]);
    const b = instance([scheduled("b")]);
    await Promise.all([a.runner.start(), b.runner.start()]);
    // Una sola programación guardada, aunque la hayan declarado los dos procesos.
    expect(await rows("SELECT name, cron FROM pgboss.schedule WHERE name = 'test.cron.minute'")).toEqual([{ name: "test.cron.minute", cron: "* * * * *" }]);

    // Además, encolado a mano desde los dos a la vez mientras se ejecuta: la cola es exclusiva.
    await until(() => runs.length >= 1, 75_000, "el planificador lanza el trabajo en el cambio de minuto");
    const extra = await Promise.all([...Array(6)].map((_, index) => (index % 2 ? a : b).runner.enqueue("test.cron.minute")));
    await sleep(6000);

    const minuteOf = (at: number) => Math.floor(at / 60_000);
    const perMinute = new Map<number, number>();
    for (const run of runs) perMinute.set(minuteOf(run.at), (perMinute.get(minuteOf(run.at)) ?? 0) + 1);
    const first = runs[0] as { by: string; at: number };
    // El disparo del planificador se ejecutó UNA vez entre los dos procesos…
    expect(runs.filter((run) => run.at - first.at < 1000).length).toBe(1);
    // …nunca dos ejecuciones a la vez…
    expect(maxActive).toBe(1);
    // …y de los seis encolados a mano entra, como mucho, uno (el resto se descarta por estar ya en cola o en curso).
    expect(extra.filter((id) => id !== null).length).toBeLessThanOrEqual(1);
    expect(runs.length).toBeLessThanOrEqual(2 + (perMinute.size - 1));
  }, 120_000);

  it("parada ordenada: espera al trabajo en curso y lo deja completado", async () => {
    let finished = false;
    const { runner } = instance([
      defineJob({
        name: "test.stop.graceful",
        handler: async () => async () => {
          await sleep(1200);
          finished = true;
        },
      }),
    ]);
    await runner.start();
    await runner.enqueue("test.stop.graceful");
    await until(async () => (await jobsOf("test.stop.graceful"))[0]?.state === "active", 10_000, "el trabajo empieza");
    const startedAt = Date.now();
    await runner.stop();
    expect(finished).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(await jobsOf("test.stop.graceful")).toEqual([{ state: "completed", retry_count: 0 }]);
    expect(runner.status()).toBe("stopped");
  }, 30_000);

  it("parada ordenada: un trabajo que no termina no retiene el apagado más allá del plazo, recibe la señal y se reintentará", async () => {
    let seen: JobRun | undefined;
    const { runner } = instance(
      [
        defineJob({
          name: "test.stop.stuck",
          handler: async () => (_payload, run) => {
            seen = run;
            // No termina hasta que le llega la señal de parada.
            return new Promise<void>((_resolve, reject) => run.signal.addEventListener("abort", () => reject(new Error("abortado"))));
          },
        }),
      ],
      { stopTimeoutMs: 1000 },
    );
    await runner.start();
    await runner.enqueue("test.stop.stuck");
    await until(() => seen !== undefined, 10_000, "el trabajo empieza");
    const startedAt = Date.now();
    await runner.stop();
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(elapsed).toBeLessThan(4000);
    expect(seen?.signal.aborted).toBe(true);
    // No queda como completado ni «en curso» para siempre: vuelve a la cola para otro intento.
    expect((await jobsOf("test.stop.stuck"))[0]?.state).toBe("retry");
  }, 30_000);

  it("si la cola no puede arrancar no lanza: lo registra, lo reintenta y arranca cuando la base de datos vuelve", async () => {
    let broken = true;
    let done = 0;
    const handle = createDatabase(database.url);
    const logs: LogLine[] = [];
    const log = (level: LogLine["level"]) => (payload: object, message: string) => void logs.push({ level, payload, message });
    const runner = createJobRunner({
      jobs: [defineJob({ name: "test.start.retry", handler: async () => async () => void (done += 1) })],
      pool: () => ({
        query: (text, values) => (broken ? Promise.reject(new Error("connect ECONNREFUSED 10.0.0.9:5432")) : handle.pool.query(text, values)),
      }),
      logger: { info: log("info"), warn: log("warn"), error: log("error") },
      pollingIntervalSeconds: 0.5,
      startRetryMs: 300,
    });
    opened.push({ runner, handle });

    await expect(runner.start()).resolves.toBeUndefined();
    expect(runner.status()).toBe("failed");
    expect(await runner.enqueue("test.start.retry")).toBeNull();
    const failure = logs.find((line) => line.level === "error");
    expect(failure?.message).toMatch(/la cola de trabajos no ha podido arrancar/);
    expect(failure?.payload).toMatchObject({ err: expect.objectContaining({ message: expect.stringContaining("ECONNREFUSED") }) });

    broken = false;
    await until(() => runner.status() === "running", 10_000, "la cola arranca al volver la base de datos");
    await runner.enqueue("test.start.retry");
    await until(() => done === 1, 10_000, "el trabajo se ejecuta tras recuperarse");
  }, 30_000);

  it("FOGARR_WORKER=off: un proceso que solo encola no ejecuta ni programa; lo hace el trabajador (fogarr worker)", async () => {
    const ran: string[] = [];
    const job = (by: string) => defineJob({ name: "test.client.only", cron: "0 3 * * *", exclusive: false, handler: async () => async () => void ran.push(by) });
    const client = instance([job("cliente")]);
    await client.runner.start({ work: false });
    expect(client.runner.status()).toBe("running");
    expect(await client.runner.enqueue("test.client.only")).toEqual(expect.any(String));
    await sleep(1500);
    expect(ran).toEqual([]);
    expect(await rows("SELECT name FROM pgboss.schedule WHERE name = 'test.client.only'")).toEqual([]);

    const worker = instance([job("trabajador")]);
    await worker.runner.start();
    await until(() => ran.length === 1, 10_000, "el trabajador ejecuta lo encolado por el servidor");
    expect(ran).toEqual(["trabajador"]);
    expect(await rows("SELECT name FROM pgboss.schedule WHERE name = 'test.client.only'")).toEqual([{ name: "test.client.only" }]);
  }, 30_000);

  it("la programación guardada es la de las definiciones: un trabajo que pierde su cron (FOGARR_BACKUP_CRON=off) deja de estar programado", async () => {
    const handler = async () => async () => {};
    const withCron = instance([defineJob({ name: "test.schedule.toggle", cron: "0 3 * * *", handler })]);
    await withCron.runner.start();
    expect(await rows("SELECT cron, timezone FROM pgboss.schedule WHERE name = 'test.schedule.toggle'")).toEqual([
      { cron: "0 3 * * *", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    ]);
    await withCron.runner.stop();

    const without = instance([defineJob({ name: "test.schedule.toggle", exclusive: true, handler })]);
    await without.runner.start();
    expect(await rows("SELECT cron FROM pgboss.schedule WHERE name = 'test.schedule.toggle'")).toEqual([]);
  }, 30_000);

  it("encolar un trabajo que nadie ha declarado es un error de programación", async () => {
    const { runner } = instance([defineJob({ name: "test.declared.job", handler: async () => async () => {} })]);
    await runner.start();
    await expect(runner.enqueue("test.no.declarado")).rejects.toThrow(/no declarado/);
  });
});
