import { describe, expect, it } from "vitest";
import { OptionsError, parseImportOptions } from "./options";
import { runPreflight } from "./preflight";
import { renderReportMarkdown } from "./report";
import { runImport } from "./run";
import { EXIT, type ImportSource, type ImportTarget, type SourceSnapshot } from "./types";

const snapshot = (overrides: Partial<SourceSnapshot> = {}): SourceSnapshot => ({
  lastMigration: "20260101000000_ejemplo",
  counts: { Expense: 1, Split: 2 },
  userIds: ["u1", "u2"],
  expenses: [{ id: "e1", amount: 1000, currency: "EUR", minorUnit: 2, coupleId: "c1", paidById: "u1" }],
  splits: [
    { id: "s1", expenseId: "e1", userId: "u1", amount: 500 },
    { id: "s2", expenseId: "e1", userId: "u2", amount: 500 },
  ],
  ...overrides,
});

function fakes(source: SourceSnapshot, verificationOk = true) {
  const log: string[] = [];
  let sealed = false;
  const importSource: ImportSource = {
    async read() {
      log.push("read");
      return source;
    },
    async close() {},
  };
  const target: ImportTarget = {
    isSealed: async () => sealed,
    async withTransaction(work) {
      log.push("begin");
      const result = await work({
        async load() {
          log.push("load");
          return { created: { expenses_expense: 1 }, updated: {} };
        },
        async verify() {
          log.push("verify");
          return { ok: verificationOk, checks: [{ code: "V-1", ok: verificationOk }] };
        },
        async recordState() {
          log.push("recordState");
        },
      });
      log.push(result.commit ? "commit" : "rollback");
      return result.value;
    },
    async seal() {
      sealed = true;
      log.push("seal");
    },
  };
  return { log, deps: { source: importSource, target, now: () => new Date("2026-12-07T10:00:00.000Z") } };
}

const args = ["--source", "mysql://lector:clave@host:3306/killbill", "--uploads", "/import/uploads"];

describe("parseImportOptions", () => {
  it("aplica los valores por defecto", () => {
    expect(parseImportOptions(args)).toMatchObject({
      dryRun: false,
      timezone: "Europe/Madrid",
      reportDir: "/data/import-killbill",
      onlyHouseholds: null,
      finalize: false,
    });
  });

  it("lee las opciones de ensayo", () => {
    const options = parseImportOptions([...args, "--dry-run", "--only-households", "a, b", "--accept-source-drift"]);
    expect(options).toMatchObject({ dryRun: true, onlyHouseholds: ["a", "b"], acceptSourceDrift: true });
  });

  it("admite el fichero con la URL por variable de entorno", () => {
    const options = parseImportOptions(["--skip-uploads"], { FOGARR_IMPORT_SOURCE_FILE: "/run/secrets/kb" });
    expect(options.sourceFile).toBe("/run/secrets/kb");
  });

  it("rechaza combinaciones no válidas", () => {
    expect(() => parseImportOptions([])).toThrow(OptionsError);
    expect(() => parseImportOptions(["--source", "postgres://x", "--skip-uploads"])).toThrow(OptionsError);
    expect(() => parseImportOptions(["--source", "mysql://x"])).toThrow(OptionsError);
    expect(() => parseImportOptions([...args, "--timezone", "Marte/Olimpo"])).toThrow(OptionsError);
    expect(() => parseImportOptions(["--finalize", "--dry-run"])).toThrow(OptionsError);
    expect(() => parseImportOptions([...args, "--no-existe"])).toThrow(OptionsError);
  });
});

describe("runPreflight", () => {
  it("un origen coherente no tiene anomalías", () => {
    expect(runPreflight(snapshot())).toEqual([]);
  });

  it("detecta partes que no suman, negativas, moneda distinta y claves rotas", () => {
    const anomalies = runPreflight(
      snapshot({
        expenses: [
          { id: "e1", amount: 1000, currency: "EUR", minorUnit: 2, coupleId: "c1", paidById: "u1" },
          { id: "e2", amount: 300, currency: "USD", minorUnit: 2, coupleId: "c1", paidById: "fantasma" },
        ],
        splits: [
          { id: "s1", expenseId: "e1", userId: "u1", amount: 1100 },
          { id: "s2", expenseId: "e1", userId: "u2", amount: -50 },
        ],
      }),
    );
    expect(anomalies.map((item) => item.code)).toEqual(["B-SPLIT-SUM", "B-SPLIT-NEGATIVE", "B-CURRENCY", "B-FK"]);
    expect(anomalies.every((item) => item.severity === "blocker")).toBe(true);
  });
});

describe("runImport", () => {
  it("en simulación ejecuta carga y verificación y termina SIEMPRE en ROLLBACK", async () => {
    const { log, deps } = fakes(snapshot());
    const report = await runImport(parseImportOptions([...args, "--dry-run"]), deps);
    expect(log).toEqual(["read", "begin", "load", "verify", "rollback"]);
    expect(report).toMatchObject({ mode: "dry-run", committed: false, exitCode: EXIT.OK });
    expect(renderReportMarkdown(report)).toContain("SIMULACIÓN");
  });

  it("la importación real confirma y registra el estado", async () => {
    const { log, deps } = fakes(snapshot());
    const report = await runImport(parseImportOptions(args), deps);
    expect(log).toEqual(["read", "begin", "load", "verify", "recordState", "commit"]);
    expect(report).toMatchObject({ mode: "import", committed: true, exitCode: EXIT.OK });
  });

  it("con bloqueantes no abre la transacción (código 1)", async () => {
    const { log, deps } = fakes(snapshot({ splits: [{ id: "s1", expenseId: "e1", userId: "u1", amount: 1 }] }));
    const report = await runImport(parseImportOptions(args), deps);
    expect(log).toEqual(["read"]);
    expect(report.exitCode).toBe(EXIT.BLOCKERS);
  });

  it("si la verificación falla revierte (código 2)", async () => {
    const { log, deps } = fakes(snapshot(), false);
    const report = await runImport(parseImportOptions(args), deps);
    expect(log.at(-1)).toBe("rollback");
    expect(report).toMatchObject({ committed: false, exitCode: EXIT.VERIFICATION_FAILED });
  });

  it("--finalize sella y después la herramienta se niega a ejecutarse (código 3)", async () => {
    const { log, deps } = fakes(snapshot());
    expect((await runImport(parseImportOptions(["--finalize"]), deps)).exitCode).toBe(EXIT.OK);
    expect((await runImport(parseImportOptions(args), deps)).exitCode).toBe(EXIT.CONFIG);
    expect(log).toEqual(["seal"]);
  });
});
