import { describe, expect, it } from "vitest";
import { contactCreateInputSchema, contactUpdateInputSchema, documentCreateInputSchema } from "./directory";

describe("esquemas de la agenda y el archivador", () => {
  const ok = (input: unknown) => contactCreateInputSchema.safeParse(input).success;

  it("RF-NUC-165 (a): nombre, al menos un tipo conocido y correo, web y teléfono bien formados", () => {
    expect(ok({ name: "Fontanería Pérez", kinds: ["plumber"] })).toBe(true);
    expect(ok({ name: "Fontanería Pérez", kinds: [] })).toBe(false);
    expect(ok({ name: "Fontanería Pérez", kinds: ["astronaut"] })).toBe(false);
    expect(ok({ name: "", kinds: ["plumber"] })).toBe(false);
    expect(ok({ name: "x".repeat(121), kinds: ["plumber"] })).toBe(false);
    expect(ok({ name: "A", kinds: ["plumber"], email: "info@fontaneria.example" })).toBe(true);
    expect(ok({ name: "A", kinds: ["plumber"], email: "no-es-un-correo" })).toBe(false);
    expect(ok({ name: "A", kinds: ["plumber"], website: "https://fontaneria.example/contacto" })).toBe(true);
    expect(ok({ name: "A", kinds: ["plumber"], website: "javascript:alert(1)" })).toBe(false);
    expect(ok({ name: "A", kinds: ["plumber"], website: "fontaneria" })).toBe(false);
    expect(ok({ name: "A", kinds: ["plumber"], phone: "+34 600 00 00 00" })).toBe(true);
    expect(ok({ name: "A", kinds: ["plumber"], phone: "llámame" })).toBe(false);
    expect(ok({ name: "A", kinds: ["plumber"], rating: 6 })).toBe(false);
  });

  it("RF-NUC-165 (e): editar admite vaciar un campo con null y archivar", () => {
    expect(contactUpdateInputSchema.safeParse({ phone: null, archived: true }).success).toBe(true);
    expect(contactUpdateInputSchema.safeParse({ name: null }).success).toBe(false);
  });

  it("RF-NUC-76 (a): un documento tiene título y tipo; la entidad de origen es de un módulo", () => {
    expect(documentCreateInputSchema.safeParse({ title: "Contrato de alquiler", kind: "contract" }).success).toBe(true);
    expect(documentCreateInputSchema.safeParse({ title: "", kind: "contract" }).success).toBe(false);
    expect(documentCreateInputSchema.safeParse({ title: "x".repeat(161), kind: "contract" }).success).toBe(false);
    expect(documentCreateInputSchema.safeParse({ title: "Permiso", kind: "vehicles.registration", subject: { moduleId: "vehicles", entityType: "vehicle", entityId: "v_1" } }).success).toBe(true);
    expect(documentCreateInputSchema.safeParse({ title: "Permiso", kind: "contract", subject: { moduleId: "core", entityType: "household", entityId: "h_1" } }).success).toBe(false);
    expect(documentCreateInputSchema.safeParse({ title: "DNI", kind: "identity", expiresOn: "2030-02-30" }).success).toBe(false);
  });
});
