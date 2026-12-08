import { describe, expect, it, vi } from "vitest";
import { createShutdown, type ShutdownDeps } from "./shutdown";

function setup(overrides: Partial<ShutdownDeps> = {}) {
  const steps: string[] = [];
  const logger = { info: vi.fn(), error: vi.fn() };
  const exit = vi.fn((code: number) => void steps.push(`exit:${code}`));
  const server = {
    close: vi.fn((callback?: () => void) => {
      steps.push("http");
      callback?.();
    }),
    closeIdleConnections: vi.fn(),
    closeAllConnections: vi.fn(),
  };
  const jobs = { stop: vi.fn(async () => void steps.push("jobs")) };
  const db = { $disconnect: vi.fn(async () => void steps.push("db")) };
  const shutdown = createShutdown({ server, jobs, db, logger, exit, ...overrides });
  return { shutdown, steps, logger, exit, server, jobs, db };
}

describe("createShutdown", () => {
  it("para en orden: HTTP, trabajos, base de datos y salida con código 0", async () => {
    const { shutdown, steps, server } = setup();
    await shutdown("SIGTERM");
    expect(steps).toEqual(["http", "jobs", "db", "exit:0"]);
    expect(server.closeIdleConnections).toHaveBeenCalledTimes(1);
    expect(server.closeAllConnections).not.toHaveBeenCalled();
  });

  it("es idempotente: varias señales ejecutan y registran la parada una sola vez", async () => {
    const { shutdown, logger, exit, server, jobs, db } = setup();
    const all = [shutdown("SIGTERM"), shutdown("SIGTERM"), shutdown("SIGINT")];
    expect(all[1]).toBe(all[0]);
    await Promise.all(all);
    await shutdown("SIGTERM");
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith({ signal: "SIGTERM" }, "parada ordenada");
    for (const mock of [server.close, jobs.stop, db.$disconnect, exit]) expect(mock).toHaveBeenCalledTimes(1);
  });

  it("corta las conexiones que siguen abiertas (flujos SSE) al acabar el plazo", async () => {
    vi.useFakeTimers();
    try {
      let closed: (() => void) | undefined;
      const server = {
        close: vi.fn((callback?: () => void) => void (closed = callback)),
        closeIdleConnections: vi.fn(),
        // Como `http.Server`: al cerrar la última conexión, `close` termina.
        closeAllConnections: vi.fn(() => closed?.()),
      };
      const { shutdown, steps } = setup({ server, graceMs: 5000 });
      const done = shutdown("SIGTERM");
      await vi.advanceTimersByTimeAsync(4999);
      expect(server.closeAllConnections).not.toHaveBeenCalled();
      expect(steps).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(server.closeAllConnections).toHaveBeenCalledTimes(1);
      expect(steps).toEqual(["jobs", "db", "exit:0"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("si un paso falla sigue con los demás y sale con código 1", async () => {
    const jobs = { stop: vi.fn(async () => Promise.reject(new Error("pg-boss no para"))) };
    const { shutdown, steps, logger } = setup({ jobs });
    await shutdown("SIGTERM");
    expect(steps).toEqual(["http", "db", "exit:1"]);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ step: "jobs" }), "error durante la parada");
  });
});
