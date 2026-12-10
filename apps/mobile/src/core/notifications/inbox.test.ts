import { describe, expect, it } from "@jest/globals";
import type { Notification } from "@fogarr/core/contract";
import { badgeText, inboxItems, inboxTarget } from "./inbox";

const item = (id: string, overrides: Partial<Notification> = {}): Notification => ({
  id,
  type: "core.member.joined",
  module: "core",
  title: "Nuevo miembro",
  body: "Ana se ha unido al hogar",
  path: null,
  ref: null,
  readAt: null,
  createdAt: "2026-12-10T10:00:00.000Z",
  ...overrides,
});

describe("bandeja de notificaciones de la aplicación", () => {
  it("RF-NUC-90: une las páginas en orden y sin repetir la frontera", () => {
    expect(inboxItems(undefined)).toEqual([]);
    expect(inboxItems([{ items: [item("a"), item("b")] }, { items: [item("b"), item("c")] }]).map((n) => n.id)).toEqual(["a", "b", "c"]);
  });

  it("RF-NUC-90: el contador de la campana no se enseña a 0 y se corta en 99+", () => {
    expect(badgeText(undefined)).toBeNull();
    expect(badgeText(0)).toBeNull();
    expect(badgeText(7)).toBe("7");
    expect(badgeText(150)).toBe("99+");
  });

  it("RF-NUC-90: tocar una notificación lleva a su ruta solo si es de este hogar y tiene forma de ruta", () => {
    expect(inboxTarget(item("a", { path: "/h/hh1/lists/l1" }), "hh1")).toBe("/h/hh1/lists/l1");
    expect(inboxTarget(item("a", { path: "/h/otro/lists/l1" }), "hh1")).toBeNull();
    expect(inboxTarget(item("a", { path: "https://malo.example" }), "hh1")).toBeNull();
    expect(inboxTarget(item("a"), "hh1")).toBeNull();
  });
});
