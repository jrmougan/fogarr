import { describe, expect, it } from "vitest";
import { isRestoreConfirmed, restoreConfirmation, targetHasData } from "./plan";

describe("¿hay datos que perder en el destino de una restauración?", () => {
  it("una base vacía o recién migrada no tiene datos; con usuarios u hogares, sí", () => {
    expect(targetHasData({ tables: 0, users: null, households: null })).toBe(false);
    expect(targetHasData({ tables: 60, users: 0, households: 0 })).toBe(false);
    expect(targetHasData({ tables: 60, users: 1, households: 0 })).toBe(true);
    expect(targetHasData({ tables: 60, users: 0, households: 2 })).toBe(true);
  });

  it("tablas que no son de fogarr cuentan como datos: no se sabe qué son", () => {
    expect(targetHasData({ tables: 3, users: null, households: null })).toBe(true);
  });
});

describe("RF-NUC-131 (confirmación): fogarr restore no pisa datos sin confirmación explícita", () => {
  const base = { yes: false, overwrite: false, interactive: false };

  it("sin terminal y sin --yes no restaura, tenga o no datos el destino", () => {
    expect(restoreConfirmation({ ...base, hasData: false }).action).toBe("refuse");
    expect(restoreConfirmation({ ...base, hasData: true }).action).toBe("refuse");
  });

  it("destino sin datos: basta --yes, o responder en el terminal", () => {
    expect(restoreConfirmation({ ...base, hasData: false, yes: true })).toEqual({ action: "proceed" });
    expect(restoreConfirmation({ ...base, hasData: false, interactive: true })).toEqual({ action: "ask", expect: "yes" });
  });

  it("destino con datos: --yes solo NO basta; hace falta --overwrite o escribir el nombre de la base de datos", () => {
    const refused = restoreConfirmation({ ...base, hasData: true, yes: true });
    expect(refused).toMatchObject({ action: "refuse" });
    expect((refused as { reason: string }).reason).toMatch(/--overwrite/);
    expect(restoreConfirmation({ ...base, hasData: true, overwrite: true }).action).toBe("refuse");
    expect(restoreConfirmation({ ...base, hasData: true, yes: true, overwrite: true })).toEqual({ action: "proceed" });
    expect(restoreConfirmation({ ...base, hasData: true, interactive: true })).toEqual({ action: "ask", expect: "database-name" });
    // Con --yes no se pregunta aunque haya terminal: sin --overwrite se rechaza.
    expect(restoreConfirmation({ ...base, hasData: true, yes: true, interactive: true }).action).toBe("refuse");
  });

  it("en el terminal: sin datos vale «s», «si» o «sí»; con datos, solo el nombre exacto de la base de datos", () => {
    for (const answer of ["s", "S", " si ", "sí", "SÍ"]) expect(isRestoreConfirmed("yes", answer, "fogarr"), answer).toBe(true);
    for (const answer of ["", "n", "no", "fogarr"]) expect(isRestoreConfirmed("yes", answer, "fogarr"), answer).toBe(false);
    expect(isRestoreConfirmed("database-name", "fogarr", "fogarr")).toBe(true);
    for (const answer of ["", "s", "sí", "Fogarr"]) expect(isRestoreConfirmed("database-name", answer, "fogarr"), answer).toBe(false);
  });
});
