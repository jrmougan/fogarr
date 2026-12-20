import { describe, expect, it } from "vitest";
import { isWebSession } from "@/core/kernel";
import { makeActor, makeLoadedContext } from "@/core/testing";
import { registry } from "@/modules/registry";
import { readOnlyContext } from "./feeds";

describe("contexto de la descarga de un feed", () => {
  it("RF-NUC-105 (solo lectura): el actor del feed no es una sesión web y el contexto niega toda escritura", () => {
    const { ctx } = makeLoadedContext(registry.descriptors, { actor: makeActor({ kind: "user", userId: "u1", deviceId: null, readOnly: true }) });
    expect(isWebSession(ctx.actor)).toBe(false);
    const feedCtx = readOnlyContext(ctx);
    expect(feedCtx.can("core.calendar.read")).toBe(ctx.can("core.calendar.read"));
    expect(feedCtx.can("core.reminder.create")).toBe(false);
    expect(feedCtx.denial("core.reminder.create")).toBe("role");
    expect(feedCtx.denial("core.calendar.read")).toBe(ctx.denial("core.calendar.read"));
  });
});
