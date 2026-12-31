import { describe, expect, it } from "vitest";
import { unstorableText } from "./unstorable-text";

describe("unstorableText", () => {
  it("RNF-NUC-11: el carácter nulo y el medio emoji son un dato no válido; lo demás sigue siendo un fallo", () => {
    expect(unstorableText({ code: "22021" })?.code).toBe("VALIDATION_ERROR");
    expect(unstorableText({ code: "22P05" })?.status).toBe(422);
    expect(unstorableText({ code: "22P02", detail: "Unicode high surrogate must not follow a high surrogate." })?.status).toBe(422);
    // Un 22P02 por otra causa (un número o un enumerado mal formado) es un error nuestro.
    for (const other of [{ code: "22P02", detail: "Token \"x\" is invalid." }, { code: "22P02" }, { code: "23503" }, new Error("x"), null, undefined]) expect(unstorableText(other)).toBeNull();
  });
});
