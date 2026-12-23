import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { withoutGenerated } from "./generated";

describe("withoutGenerated", () => {
  it("quita identificadores y la hora del registro, también dentro de una ruta o de una clave", () => {
    const id = "a4000b4000c4000d4000e400";
    const uuid = "40004000-4000-4000-8000-400040004000";
    expect(withoutGenerated(JSON.stringify({ id, path: `/h/${id}/x`, dedupeKey: `reminder:${id}:due`, requestId: uuid, time: 1_798_400_040_000 }))).not.toContain("4000");
    for (let index = 0; index < 200; index += 1) expect(withoutGenerated(`"${createId()}" ${randomUUID()}`)).toBe('"<id>" <uuid>');
  });

  it("deja todo lo demás: un importe filtrado se sigue viendo, solo, en un texto o pegado a un identificador", () => {
    const id = createId();
    for (const leak of ['{"amountCents":4000}', '{"summary":"Pagó 4000 céntimos"}', `{"key":"${id}:4000"}`, `{"id":"${id}","total":"4000"}`, '{"createdAt":4000}', '{"time":4000}']) {
      expect(withoutGenerated(leak), leak).toContain("4000");
    }
  });
});
