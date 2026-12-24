import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseKeywords } from "./aisle-keywords-text";
import { itemLink } from "./item-link";
import { parsePrice, priceText } from "./price-text";
import { canShop } from "./read-only";
import { useWakeLock } from "./use-wake-lock";

describe("RF-LIS-25 (web): enlace y precio de un deseo", () => {
  it("RF-LIS-25: solo una dirección web llega a un enlace, con su servidor a la vista", () => {
    expect(itemLink("https://tienda.example/bici?color=rojo")).toEqual({ href: "https://tienda.example/bici?color=rojo", host: "tienda.example" });
    for (const url of [null, undefined, "", "javascript:alert(1)", "data:text/html,x", "/ruta", "https://tienda.example@otro.example"]) expect(itemLink(url)).toBeNull();
  });

  it("RF-LIS-25: el precio se teclea con coma o punto, vacío lo quita y lo que no es un importe no vale", () => {
    expect(parsePrice("12,5")).toEqual({ kind: "set", cents: 1250 });
    expect(parsePrice(" 0.99 ")).toEqual({ kind: "set", cents: 99 });
    expect(parsePrice(" ")).toEqual({ kind: "set", cents: null });
    for (const text of ["-1", "1,234", "doce", "1000000"]) expect(parsePrice(text)).toEqual({ kind: "invalid" });
    expect(priceText(123450, "es")).toBe("1234,50");
    expect(priceText(null, "es")).toBe("");
  });
});

describe("RF-LIS-27 (web): palabras clave de un pasillo", () => {
  it("RF-LIS-27: se separan por comas o líneas y avisan de los límites", () => {
    expect(parseKeywords("pienso,  arena de gato\n;correa, ")).toEqual({ keywords: ["pienso", "arena de gato", "correa"], problem: null });
    expect(parseKeywords("x".repeat(41)).problem).toBe("tooLong");
    expect(parseKeywords(Array.from({ length: 51 }, (_, index) => `palabra ${index}`).join(",")).problem).toBe("tooMany");
  });
});

describe("RF-LIS-19 (web): cuándo se ofrece el modo compra", () => {
  const household = { status: "ACTIVE", permissions: ["lists.item.check"] };
  it("RF-LIS-19: solo en una lista de la compra activa y con permiso para marcar", () => {
    expect(canShop(household, { type: "SHOPPING", archivedAt: null })).toBe(true);
    expect(canShop(household, { type: "TODO", archivedAt: null })).toBe(false);
    expect(canShop(household, { type: "SHOPPING", archivedAt: "2026-12-24T10:00:00.000Z" })).toBe(false);
    expect(canShop({ ...household, status: "ARCHIVED" }, { type: "SHOPPING", archivedAt: null })).toBe(false);
    expect(canShop({ ...household, permissions: [] }, { type: "SHOPPING", archivedAt: null })).toBe(false);
  });
});

describe("RF-LIS-19 CA2 (web): pantalla encendida", () => {
  const setWakeLock = (value: unknown) => Object.defineProperty(navigator, "wakeLock", { value, configurable: true });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "wakeLock");
  });

  it("RF-LIS-19 CA2: se pide al entrar, otra vez al volver a verse la página y se suelta al salir", async () => {
    const release = vi.fn(() => Promise.resolve());
    const request = vi.fn(() => Promise.resolve({ release }));
    setWakeLock({ request });
    const hook = renderHook(() => useWakeLock());
    await act(async () => {});
    expect(request).toHaveBeenCalledExactlyOnceWith("screen");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(request).toHaveBeenCalledTimes(2);
    hook.unmount();
    expect(release).toHaveBeenCalledOnce();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("RF-LIS-19 CA2: que el navegador no lo tenga o lo niegue no es un error", async () => {
    renderHook(() => useWakeLock()).unmount();
    const request = vi.fn(() => Promise.reject(new DOMException("no", "NotAllowedError")));
    setWakeLock({ request });
    const hook = renderHook(() => useWakeLock());
    await act(async () => {});
    expect(request).toHaveBeenCalledOnce();
    hook.unmount();
  });
});
