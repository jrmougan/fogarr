import { describe, expect, it } from "vitest";
import { createId, isClientId, isEntityId } from "./ids";

describe("ids", () => {
  it("genera identificadores únicos con formato válido", () => {
    const ids = new Set(Array.from({ length: 200 }, () => createId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(isClientId(id)).toBe(true);
  });

  it("acepta cuid clásico (Prisma / killbill) como identificador de entidad", () => {
    expect(isEntityId("cjld2cjxh0000qzrmn831i7rn")).toBe(true);
    expect(isEntityId(createId())).toBe(true);
  });

  it("rechaza valores que no son identificadores", () => {
    expect(isEntityId("")).toBe(false);
    expect(isEntityId("42")).toBe(false);
    expect(isEntityId("../../etc/passwd")).toBe(false);
  });
});
