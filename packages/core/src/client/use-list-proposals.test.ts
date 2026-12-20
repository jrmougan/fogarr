import { describe, expect, it } from "vitest";
import { isOwnDecision } from "./use-list-proposals";

const decided = (status: string, decidedByYou: boolean) => ({ code: "PROPOSAL_ALREADY_DECIDED", status: 409, data: { status, decidedByYou } });

describe("RF-NUC-171 (cliente): un reintento de una decisión propia es un éxito", () => {
  it("RF-NUC-171 (c): mi aceptación ya aplicada se reconoce al aceptar, y mi descarte al descartar", () => {
    expect(isOwnDecision(decided("ACCEPTED", true), "ACCEPTED")).toBe(true);
    expect(isOwnDecision(decided("DISMISSED", true), "DISMISSED")).toBe(true);
  });

  it("RF-NUC-171 (c): si la decidió otra persona, o decidí lo contrario, es un error", () => {
    expect(isOwnDecision(decided("ACCEPTED", false), "ACCEPTED")).toBe(false);
    expect(isOwnDecision(decided("DISMISSED", true), "ACCEPTED")).toBe(false);
    expect(isOwnDecision(decided("ACCEPTED", true), "DISMISSED")).toBe(false);
  });

  it("otros errores, sin datos o que no son de la API no cuentan", () => {
    expect(isOwnDecision({ code: "LIST_NOT_FOUND", status: 404, data: { status: "ACCEPTED", decidedByYou: true } }, "ACCEPTED")).toBe(false);
    expect(isOwnDecision({ code: "PROPOSAL_ALREADY_DECIDED", status: 409 }, "ACCEPTED")).toBe(false);
    expect(isOwnDecision(new TypeError("Failed to fetch"), "ACCEPTED")).toBe(false);
    expect(isOwnDecision(null, "ACCEPTED")).toBe(false);
  });
});
