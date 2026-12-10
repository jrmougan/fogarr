import { describe, expect, it } from "@jest/globals";
import { BASE_RETRY_DELAY_MS, classifyFailure, MAX_RETRY_DELAY_MS, retryDelayMs } from "./classify";
import { base64Url, newIdempotencyKey } from "./keys";
import { entryLabel, failureReason } from "./labels";

const http = (status: number, code: string, data: Record<string, unknown> = {}) => ({ status, code, data });

describe("RF-NUC-162: qué hace la cola con cada fallo", () => {
  it("pasajeros: sin red, 5xx, 408, 429, 401 tras renovar, 426 y 409 «en curso»", () => {
    expect(classifyFailure(new TypeError("Network request failed"))).toMatchObject({ kind: "transient", code: "NETWORK", status: 0 });
    expect(classifyFailure({ code: "NETWORK" })).toMatchObject({ kind: "transient", code: "NETWORK" });
    expect(classifyFailure({ code: "REFRESH_UNAVAILABLE" })).toMatchObject({ kind: "transient", code: "REFRESH_UNAVAILABLE" });
    expect(classifyFailure(http(503, "INTERNAL_SERVER_ERROR"))).toMatchObject({ kind: "transient", status: 503 });
    expect(classifyFailure(http(408, "TIMEOUT"))).toMatchObject({ kind: "transient" });
    expect(classifyFailure(http(429, "RATE_LIMITED", { retryAfterSeconds: 30 }))).toEqual({
      kind: "transient",
      code: "RATE_LIMITED",
      status: 429,
      retryAfterMs: 30_000,
    });
    expect(classifyFailure(http(401, "UNAUTHORIZED"))).toMatchObject({ kind: "transient", code: "UNAUTHORIZED" });
    expect(classifyFailure(http(426, "CLIENT_TOO_OLD"))).toMatchObject({ kind: "transient" });
    expect(classifyFailure(http(409, "CONFLICT", { reason: "idempotency-in-progress", retryAfterSeconds: 3 }))).toEqual({
      kind: "transient",
      code: "IDEMPOTENCY_IN_PROGRESS",
      status: 409,
      retryAfterMs: 3_000,
    });
  });

  it("RF-NUC-160: 409 «clave reutilizada» es definitivo, con su motivo", () => {
    expect(classifyFailure(http(409, "CONFLICT", { reason: "idempotency-key-reused" }))).toEqual({
      kind: "failed",
      code: "IDEMPOTENCY_KEY_REUSED",
      status: 409,
    });
  });

  it("otros 4xx son definitivos; 404 se descarta; un fallo local sin estado no se reintenta", () => {
    expect(classifyFailure(http(422, "UNSUPPORTED_FILE_TYPE"))).toEqual({ kind: "failed", code: "UNSUPPORTED_FILE_TYPE", status: 422 });
    expect(classifyFailure(http(413, "PAYLOAD_TOO_LARGE"))).toMatchObject({ kind: "failed" });
    expect(classifyFailure(http(403, "FORBIDDEN"))).toMatchObject({ kind: "failed" });
    expect(classifyFailure(http(409, "HOUSEHOLD_NOT_WRITABLE"))).toMatchObject({ kind: "failed", code: "HOUSEHOLD_NOT_WRITABLE" });
    expect(classifyFailure({ status: 400 })).toEqual({ kind: "failed", code: "HTTP_400", status: 400 });
    expect(classifyFailure(http(404, "NOT_FOUND"))).toEqual({ kind: "discard", code: "NOT_FOUND", status: 404 });
    expect(classifyFailure({ code: "LOCAL_FILE_MISSING" })).toEqual({ kind: "failed", code: "LOCAL_FILE_MISSING", status: 0 });
    expect(classifyFailure(new Error("respuesta rara"))).toEqual({ kind: "failed", code: "UNKNOWN", status: 0 });
  });

  it("RF-NUC-157: DEVICE_REVOKED (o la credencial ya borrada) vacía la cola", () => {
    expect(classifyFailure(http(401, "DEVICE_REVOKED"))).toEqual({ kind: "revoked" });
    expect(classifyFailure({ code: "DEVICE_REVOKED" })).toEqual({ kind: "revoked" });
    expect(classifyFailure({ code: "NOT_PAIRED" })).toEqual({ kind: "revoked" });
  });

  it("espera creciente: 5 s, 10 s, 20 s… hasta 15 min; Retry-After manda (con un mínimo de 1 s)", () => {
    expect([1, 2, 3, 4].map((attempt) => retryDelayMs(attempt, null))).toEqual([5_000, 10_000, 20_000, 40_000]);
    expect(retryDelayMs(1, null)).toBe(BASE_RETRY_DELAY_MS);
    expect(retryDelayMs(50, null)).toBe(MAX_RETRY_DELAY_MS);
    expect(retryDelayMs(7, 2_000)).toBe(2_000);
    expect(retryDelayMs(1, 10)).toBe(1_000);
    expect(retryDelayMs(1, 24 * 60 * 60_000)).toBe(MAX_RETRY_DELAY_MS);
  });
});

describe("RF-NUC-160: claves de idempotencia", () => {
  it("256 bits del generador que se le da, en base64url de 43 caracteres imprimibles", () => {
    const asked: number[] = [];
    const key = newIdempotencyKey((count) => {
      asked.push(count);
      return new Uint8Array(count).fill(255);
    });
    expect(asked).toEqual([32]);
    expect(key).toBe(`${"_".repeat(42)}8`);
    expect(key).toMatch(/^[\x21-\x7e]{1,128}$/);
    expect(() => newIdempotencyKey(() => new Uint8Array(4))).toThrow("insuficiente");
  });

  it("base64url sin relleno", () => {
    expect(base64Url(new Uint8Array([]))).toBe("");
    expect(base64Url(new TextEncoder().encode("f"))).toBe("Zg");
    expect(base64Url(new TextEncoder().encode("fo"))).toBe("Zm8");
    expect(base64Url(new TextEncoder().encode("foo"))).toBe("Zm9v");
    expect(base64Url(new Uint8Array([251, 255]))).toBe("-_8");
  });
});

describe("RF-NUC-162: textos de «Pendientes»", () => {
  it("nombra la escritura por su destino o su procedimiento", () => {
    expect(entryLabel({ procedure: "core.attachments.upload", purpose: "core.profileImage", display: null })).toEqual({ key: "core.outbox.purposeProfileImage" });
    expect(entryLabel({ procedure: "core.attachments.upload", purpose: null, display: null })).toEqual({ key: "core.outbox.kindUpload" });
    expect(entryLabel({ procedure: "lists.items.check", purpose: null, display: null })).toEqual({ key: "core.outbox.kindOther" });
  });

  it("si quien la encoló dijo qué es, manda eso («Marcar «Leche»»)", () => {
    expect(
      entryLabel({ procedure: "lists.items.check", purpose: null, display: { key: "lists.outbox.check", values: { name: "Leche" } } }),
    ).toEqual({ key: "lists.outbox.check", values: { name: "Leche" } });
  });

  it("el motivo: texto propio, el del error de la API si existe, o el código", () => {
    const known = (key: string) => key === "errors.UNSUPPORTED_FILE_TYPE";
    expect(failureReason({ lastErrorCode: null }, known)).toBeNull();
    expect(failureReason({ lastErrorCode: "IDEMPOTENCY_KEY_REUSED" }, known)).toEqual({ key: "core.outbox.errorKeyReused" });
    expect(failureReason({ lastErrorCode: "UNSUPPORTED_FILE_TYPE" }, known)).toEqual({ key: "errors.UNSUPPORTED_FILE_TYPE" });
    expect(failureReason({ lastErrorCode: "INVALID_THING" }, known)).toEqual({ key: "core.outbox.errorCode", values: { code: "INVALID_THING" } });
  });

  it("RF-GAS-75 CA3: el error de un módulo se dice con el texto del módulo del procedimiento («La categoría no existe…»)", () => {
    const known = (key: string) => key === "expenses.errors.INVALID_CATEGORY" || key === "errors.FORBIDDEN";
    expect(failureReason({ lastErrorCode: "INVALID_CATEGORY", procedure: "expenses.expenses.create" }, known)).toEqual({ key: "expenses.errors.INVALID_CATEGORY" });
    expect(failureReason({ lastErrorCode: "FORBIDDEN", procedure: "expenses.expenses.create" }, known)).toEqual({ key: "errors.FORBIDDEN" });
    expect(failureReason({ lastErrorCode: "INVALID_CATEGORY", procedure: "core.attachments.upload" }, known)).toEqual({ key: "core.outbox.errorCode", values: { code: "INVALID_CATEGORY" } });
  });

  it("RF-GAS-75 CA2: el fallo de una subida con destino de un módulo se dice con el texto de ese módulo", () => {
    const known = (key: string) => key === "expenses.errors.RECEIPT_EXPENSE_MISSING";
    expect(failureReason({ lastErrorCode: "RECEIPT_EXPENSE_MISSING", procedure: "core.attachments.upload", purpose: "expenses.receipt" }, known)).toEqual({
      key: "expenses.errors.RECEIPT_EXPENSE_MISSING",
    });
  });
});
