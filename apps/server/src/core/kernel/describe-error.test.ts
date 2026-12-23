import pino from "pino";
import { describe, expect, it } from "vitest";
import { describeError, sanitizeMessage } from "./describe-error";
import { loggerOptions } from "./logger";

/**
 * Un importe con más cifras seguidas que la hora en milisegundos (13) y que cualquier tramo de un UUID (12):
 * no puede salir por casualidad dentro de ellos. «4820», sí.
 */
const AMOUNT_CENTS = 4_820_482_048_204_820;
const AMOUNT_UNITS = "48204820482048";
const AMOUNT = `${AMOUNT_UNITS},20`;

/** Una línea del registro, tal como sale del proceso con la configuración real. */
function logged(error: unknown): string {
  const lines: string[] = [];
  pino({ ...loggerOptions, level: "info" }, { write: (line: string) => void lines.push(line) }).error({ err: error }, "falló");
  return lines.join("");
}

/** El error de `pg` ante una fila que incumple una restricción: los valores van en varias propiedades. */
function databaseError(): Error {
  class DatabaseError extends Error {}
  return Object.assign(new DatabaseError('duplicate key value violates unique constraint "core_user_email_key"'), {
    severity: "ERROR",
    code: "23505",
    detail: "Key (email)=(ana@casa.test) already exists.",
    where: `COPY core_user, line 1: Ana García ${AMOUNT} €`,
    schema: "public",
    table: "core_user",
    constraint: "core_user_email_key",
    routine: "_bt_check_unique",
    parameters: ["ana@casa.test", "Ana García", AMOUNT_CENTS],
    query: "insert into core_user values ('ana@casa.test')",
  });
}

describe("describeError: qué se registra de un error inesperado", () => {
  it("RNF-NUC-11: de PostgreSQL salen el código, la tabla y la restricción; nunca los valores de la fila", () => {
    const line = logged(databaseError());
    expect(JSON.parse(line).err).toMatchObject({ type: "DatabaseError", code: "23505", db: { table: "core_user", constraint: "core_user_email_key" } });
    for (const datum of ["ana@", "casa.test", "Ana", "García", String(AMOUNT_CENTS), AMOUNT_UNITS, "insert into"]) expect(line).not.toContain(datum);
  });

  it("RNF-NUC-11: de una validación salen el campo y la clase de fallo, no el valor ni el objeto", () => {
    const error = Object.assign(new Error("Output validation failed"), {
      issues: [
        { code: "invalid_type", path: ["items", 3, "amountCents"], message: `esperaba número, llegó «Ana ${AMOUNT}»`, input: `Ana ${AMOUNT}` },
        { code: "custom", path: ["byMember", "Ana García"], message: "x" },
      ],
      data: { name: "Ana", amountCents: AMOUNT_CENTS },
    });
    const line = logged(error);
    expect(JSON.parse(line).err.issues).toEqual(["items.#.amountCents invalid_type", "byMember.[…] custom"]);
    for (const datum of ["Ana", AMOUNT_UNITS, String(AMOUNT_CENTS)]) expect(line).not.toContain(datum);
  });

  it("RNF-NUC-11: la traza se conserva y no arrastra el mensaje, ni aunque una línea suya imite una posición", () => {
    const report = describeError(new Error("boom\n    at Ana debe 48 (/secreto/ana)\n    at x (/secreto/luis)"));
    expect(report.stack?.[0]).toMatch(/describe-error\.test\.ts:\d+/);
    expect(JSON.stringify(report)).not.toMatch(/secreto|Ana/);
    const renamed = new Error("uno");
    renamed.stack = "Error: clave fgr_abc\n    con Ana\n    at f (/app/dist/main.js:1:2)";
    expect(describeError(renamed).stack).toEqual(["at f (/app/dist/main.js:1:2)"]);
  });

  it("RNF-NUC-11: la traza llega hasta donde ha fallado también tras un `await` y dentro de `Promise.all`", async () => {
    async function failingQuery(): Promise<never> {
      await Promise.resolve();
      throw new Error("falló");
    }
    const direct = await (async () => await failingQuery())().catch((error: unknown) => describeError(error));
    expect((direct as { stack?: string[] }).stack?.[0]).toContain("failingQuery");
    const grouped = await (async () => await Promise.all([failingQuery()]))().catch((error: unknown) => describeError(error));
    expect((grouped as { stack?: string[] }).stack?.[0]).toContain("failingQuery");
    // Las formas de V8 que cierran casi toda traza asíncrona, tal como salen del servidor compilado.
    const compiled = new Error("falló");
    const frames = ["at list (file:///app/dist/main.js:10:3)", "at async Promise.all (index 0)", "at async file:///app/node_modules/x/index.mjs:156:24"];
    compiled.stack = `Error: falló\n${frames.map((frame) => `    ${frame}`).join("\n")}`;
    expect(describeError(compiled).stack).toEqual(frames);
  });

  it("RNF-NUC-11: sigue las causas, sin perderse en un ciclo, y admite que se lance cualquier cosa", () => {
    const loop = new TypeError("fuera", { cause: databaseError() });
    expect(describeError(loop).cause).toMatchObject({ type: "DatabaseError", code: "23505" });
    loop.cause = loop;
    expect(JSON.stringify(describeError(loop)).match(/TypeError/g)?.length).toBeLessThan(10);
    expect(describeError("clave fgr_abc")).toEqual({ type: "(string)", message: "" });
    expect(logged({ password: "secreta" })).not.toContain("secreta");
    expect(logged(null)).toContain("(null)");
  });

  it("RNF-NUC-11: el mensaje pierde lo que se interpola en él y conserva lo que ayuda", () => {
    expect(sanitizeMessage("Cannot read properties of undefined (reading 'householdId')")).toBe("Cannot read properties of undefined (reading […]");
    expect(sanitizeMessage("Output validation failed")).toBe("Output validation failed");
    expect(sanitizeMessage('invalid input syntax for type integer: "Ana 48,20"')).toBe("invalid input syntax for type integer: […]");
    expect(sanitizeMessage(`"Ana 48"... is not valid JSON`)).not.toContain("Ana");
    expect(sanitizeMessage("no vale 'l'Hospitalet de Ana' aquí")).not.toMatch(/Hospitalet|Ana/);
    expect(sanitizeMessage("the user's row can't be saved")).toBe("the user's row can't be saved");
    expect(sanitizeMessage("no vale «Ana» sin cerrar “Luis")).not.toMatch(/Ana|Luis/);
    expect(sanitizeMessage("falla https://u:clave@host/x?token=abc y ana@casa.test con fgd_a_xyz y 48,20 €")).toBe("falla […] y […] con […] y # €");
    expect(sanitizeMessage('uuid no válido "Ana\u2028García\u2029"')).toBe("uuid no válido […]");
    expect(sanitizeMessage("no vale token=abc de Ana")).toBe("no vale token=[…]");
    expect(sanitizeMessage(`secreto ${"a1B2".repeat(10)} fin`)).toBe("secreto […] fin");
    expect(sanitizeMessage("x".repeat(5) + " y".repeat(5_000)).length).toBeLessThanOrEqual(300);
  });
});
