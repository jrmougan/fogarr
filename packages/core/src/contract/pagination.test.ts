import { describe, expect, it } from "vitest";
import { z } from "zod";
import { pageOf, pageQuerySchema } from "./pagination";

describe("paginación", () => {
  it("limita el tamaño de página a 100", () => {
    expect(pageQuerySchema.parse({ limit: "25" })).toEqual({ limit: 25 });
    expect(() => pageQuerySchema.parse({ limit: 101 })).toThrow();
  });

  it("pageOf devuelve { items, nextCursor }", () => {
    const page = pageOf(z.object({ id: z.string() }));
    expect(page.parse({ items: [{ id: "a" }], nextCursor: null })).toEqual({
      items: [{ id: "a" }],
      nextCursor: null,
    });
  });
});
