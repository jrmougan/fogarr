import { describe, expect, it } from "vitest";
import { defineJob, JobDefinitionError, resolveJobOptions, validateJobs } from "./define";

const handler = async () => async () => {};

describe("defineJob", () => {
  it("acepta nombres <propietario>.<nombre> y rechaza el resto", () => {
    for (const name of ["core.attachments.purge", "expenses.recurring.materialize", "core.backup.run"]) {
      expect(defineJob({ name, handler }).name).toBe(name);
    }
    for (const name of ["purge", "Core.x", "core.", ".x", "core x.y", "core.x;drop"]) {
      expect(() => defineJob({ name, handler }), name).toThrow(JobDefinitionError);
    }
  });

  it("exige una expresión cron de cinco campos", () => {
    expect(defineJob({ name: "core.a.b", cron: "*/5 * * * *", handler }).cron).toBe("*/5 * * * *");
    for (const cron of ["off", "* * * *", "* * * * * *", "@daily", "0 3 * * * ; rm"]) {
      expect(() => defineJob({ name: "core.a.b", cron, handler }), cron).toThrow(/cron/);
    }
  });

  it("valida los reintentos y la caducidad", () => {
    expect(() => defineJob({ name: "core.a.b", handler, retryLimit: -1 })).toThrow(/retryLimit/);
    expect(() => defineJob({ name: "core.a.b", handler, expireInSeconds: 0 })).toThrow(/expireInSeconds/);
  });

  it("por defecto: 3 reintentos con espera creciente; exclusivo solo si lleva cron", () => {
    expect(resolveJobOptions(defineJob({ name: "core.a.b", handler }))).toEqual({
      retryLimit: 3,
      retryDelaySeconds: 30,
      expireInSeconds: 900,
      exclusive: false,
      catchUp: false,
    });
    expect(resolveJobOptions(defineJob({ name: "core.a.b", cron: "0 3 * * *", handler })).exclusive).toBe(true);
    expect(resolveJobOptions(defineJob({ name: "core.a.b", cron: "0 3 * * *", handler, exclusive: false })).exclusive).toBe(false);
  });

  it("un nombre repetido es un error de arranque", () => {
    const job = defineJob({ name: "core.a.b", handler });
    expect(() => validateJobs([job, { ...job }])).toThrow(/dos veces/);
  });
});
