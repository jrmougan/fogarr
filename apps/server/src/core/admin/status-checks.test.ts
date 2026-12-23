import { describe, expect, it } from "vitest";
import { STATUS_CHECK_IDS, STATUS_REASON_LEVELS, STATUS_REASONS, type StatusCheckId, type StatusReason } from "@fogarr/core/kernel";
import { backupMaxAgeMs, statusChecks, type StatusFacts } from "./status-checks";

const NOW = new Date("2026-12-22T12:00:00Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const GB = 1024 ** 3;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const FACTS: StatusFacts = {
  now: NOW,
  startedAt: ago(10 * DAY),
  serverVersion: "1.2.3",
  apiRevision: 43,
  worker: "inline",
  heartbeat: { at: ago(MINUTE), version: "1.2.3" },
  backup: { cron: "0 3 * * *", last: { ok: true, at: ago(DAY / 2).toISOString(), file: "a.sql.gz", sizeBytes: 9, error: null }, fileExists: true },
  disk: { freeBytes: 50 * GB, totalBytes: 100 * GB },
  publicUrl: "https://casa.test",
  push: "generic",
  pairing: true,
  ocrProviders: ["gemini"],
  mail: null,
};
const mail = (change: Partial<NonNullable<StatusFacts["mail"]>>): Partial<StatusFacts> => ({ mail: { sentAt: null, failure: null, insecure: false, ...change } });
const SENT_AT = "2026-12-22T11:00:00.000Z";
const FAILURE = { at: "2026-12-22T11:30:00.000Z", code: "AUTH" } as const;
const lastOk = FACTS.backup.last as NonNullable<StatusFacts["backup"]["last"]>;
const failed = { ...lastOk, ok: false, file: null, sizeBytes: null, error: "se rompió" };
const backup = (change: Partial<StatusFacts["backup"]>): Partial<StatusFacts> => ({ backup: { ...FACTS.backup, ...change } });
const disk = (freeBytes: number, totalBytes: number): Partial<StatusFacts> => ({ disk: { freeBytes, totalBytes } });
const stale = { at: ago(6 * MINUTE), version: "1.2.3" };

const CASES: Array<[StatusCheckId, StatusReason, string, Partial<StatusFacts>, Record<string, string | number>]> = [
  ["worker", "workerOk", "con latido", {}, { lastSeenAt: ago(MINUTE).toISOString() }],
  ["worker", "workerOk", "con el latido justo en el límite", { heartbeat: { at: ago(5 * MINUTE), version: "1.2.3" } }, { lastSeenAt: ago(5 * MINUTE).toISOString() }],
  ["worker", "workerStarting", "recién arrancado, sin latido", { startedAt: ago(MINUTE), heartbeat: null }, {}],
  ["worker", "workerStarting", "recién arrancado, latido viejo", { startedAt: ago(MINUTE), heartbeat: stale }, {}],
  ["worker", "workerStarting", "recién actualizado: el latido es de antes", { startedAt: ago(MINUTE), heartbeat: { at: ago(2 * MINUTE), version: "1.2.2" } }, {}],
  ["worker", "workerDown", "inline, latido viejo", { heartbeat: stale }, { lastSeenAt: stale.at.toISOString() }],
  ["worker", "workerDown", "inline, nunca", { heartbeat: null }, {}],
  ["worker", "workerSeparateDown", "aparte, latido viejo", { worker: "off", heartbeat: stale }, { lastSeenAt: stale.at.toISOString() }],
  ["worker", "workerVersionMismatch", "otra versión", { worker: "off", heartbeat: { at: ago(MINUTE), version: "1.2.2" } }, { workerVersion: "1.2.2", serverVersion: "1.2.3" }],
  ["backup", "backupOk", "reciente", {}, { lastBackupAt: lastOk.at, sizeBytes: 9 }],
  ["backup", "backupOk", "carpeta ilegible: no se afirma que falte", backup({ fileExists: null }), { lastBackupAt: lastOk.at, sizeBytes: 9 }],
  ["backup", "backupFailed", "la última falló", backup({ last: failed }), { failedAt: lastOk.at, error: "se rompió" }],
  ["backup", "backupFailed", "también con el cron apagado", backup({ last: failed, cron: null }), { failedAt: lastOk.at, error: "se rompió" }],
  ["backup", "backupOff", "cron apagado", backup({ cron: null }), {}],
  ["backup", "backupNever", "ninguna", backup({ last: null, fileExists: null }), {}],
  ["backup", "backupStale", "tres días con copia diaria", backup({ last: { ...lastOk, at: ago(3 * DAY).toISOString() } }), { lastBackupAt: ago(3 * DAY).toISOString() }],
  ["backup", "backupOk", "tres días con copia semanal", backup({ cron: "0 3 * * 0", last: { ...lastOk, at: ago(3 * DAY).toISOString() } }), { lastBackupAt: ago(3 * DAY).toISOString(), sizeBytes: 9 }],
  ["backup", "backupMissing", "sin su fichero", backup({ fileExists: false }), { file: "a.sql.gz" }],
  ["disk", "diskOk", "holgado", {}, { freeBytes: 50 * GB, totalBytes: 100 * GB }],
  ["disk", "diskLow", "menos de 1 GB", disk(GB - 1, 5 * GB), { freeBytes: GB - 1, totalBytes: 5 * GB }],
  ["disk", "diskLow", "menos del 10 %", disk(9 * GB, 100 * GB), { freeBytes: 9 * GB, totalBytes: 100 * GB }],
  ["disk", "diskCritical", "menos de 200 MB", disk(200 * 1024 ** 2 - 1, GB), { freeBytes: 200 * 1024 ** 2 - 1, totalBytes: GB }],
  ["disk", "diskUnknown", "ilegible", { disk: null }, {}],
  ["https", "httpsOk", "https", {}, {}],
  ["https", "httpLocal", "localhost", { publicUrl: "http://localhost:5173" }, {}],
  ["https", "httpLocal", "127.0.0.1", { publicUrl: "http://127.0.0.1:3000" }, {}],
  ["https", "httpLocal", "::1", { publicUrl: "http://[::1]:3000" }, {}],
  ["https", "httpInsecure", "red local", { publicUrl: "http://192.168.1.10:3000" }, {}],
  ["push", "pushGeneric", "genérico", {}, {}],
  ["push", "pushFull", "con contenido", { push: "full" }, {}],
  ["push", "pushOff", "apagado", { push: "off" }, {}],
  ["pairing", "pairingOn", "activado", {}, {}],
  ["pairing", "pairingOff", "apagado", { pairing: false }, {}],
  ["ocr", "ocrOn", "dos proveedores", { ocrProviders: ["gemini", "openrouter"] }, { providers: "gemini, openrouter" }],
  ["ocr", "ocrOff", "ninguno", { ocrProviders: [] }, {}],
  ["mail", "mailUnavailable", "sin SMTP", {}, {}],
  ["mail", "mailUntested", "sin ningún envío", mail({}), {}],
  ["mail", "mailOk", "el último salió", mail({ sentAt: SENT_AT }), { sentAt: SENT_AT }],
  ["mail", "mailFailing", "el último falló, aunque antes salieran", mail({ sentAt: SENT_AT, failure: FAILURE }), { failedAt: FAILURE.at, code: "AUTH" }],
  ["mail", "mailInsecure", "sin cifrar", mail({ insecure: true }), {}],
  ["version", "versionInstalled", "siempre", {}, { version: "1.2.3", apiRevision: 43 }],
];

describe("statusChecks", () => {
  it.each(CASES)("RF-NUC-05 (%s): %s, %s", (id, reason, _when, change, params) => {
    expect(statusChecks({ ...FACTS, ...change }).find((check) => check.id === id)).toEqual({ id, reason, level: STATUS_REASON_LEVELS[reason], params });
  });

  it("RF-NUC-05: todos los motivos tienen su caso y las comprobaciones salen en su orden", () => {
    expect([...new Set(CASES.map(([, reason]) => reason))].sort()).toEqual([...STATUS_REASONS].sort());
    expect(statusChecks(FACTS).map((check) => check.id)).toEqual([...STATUS_CHECK_IDS]);
  });
});

describe("statusChecks: correo sin cifrar", () => {
  it("RF-NUC-05: se avisa además de cómo va, no en su lugar", () => {
    const reasons = (change: Partial<StatusFacts>) => statusChecks({ ...FACTS, ...change }).filter((check) => check.id === "mail").map((check) => check.reason);
    expect(reasons(mail({ insecure: true, sentAt: SENT_AT }))).toEqual(["mailInsecure", "mailOk"]);
    expect(reasons(mail({ insecure: true, failure: FAILURE }))).toEqual(["mailInsecure", "mailFailing"]);
    expect(reasons(mail({ sentAt: SENT_AT }))).toEqual(["mailOk"]);
  });
});

describe("backupMaxAgeMs", () => {
  it.each([
    ["0 3 * * *", 2],
    ["*/30 * * * *", 2],
    ["0 3 * * 0", 8],
    ["0 3 * * 7", 8],
    ["0 3 * * 1-5", 4],
    ["0 3 1 * *", 32],
    ["0 3 */10 * *", 11],
    ["0 3 1 1 *", 366],
    ["0 3 1 * 1", 8],
    ["0 3 40 * *", 8],
    ["0 3 5-1 * *", 8],
    ["0 3 31 2 *", 8],
  ])("RF-NUC-05 (copia antigua): «%s» admite %d días", (cron, days) => {
    expect(backupMaxAgeMs(cron) / DAY).toBe(days);
  });
});
