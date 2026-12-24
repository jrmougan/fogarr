import { describe, expect, it } from "vitest";
import { ITEM_URL_MAX } from "./types";
import { estimatedTotalCents, normalizeItemUrl } from "./wish";

const set = (url: string | null) => ({ kind: "set", url });

describe("RF-LIS-25: enlace de un deseo", () => {
  it.each([
    "https://tienda.example/bici",
    "http://tienda.example",
    "https://tienda.example:8443/a?b=c&d=%20#pie",
    "https://tienda.example?ref=1",
    "HTTPS://Tienda.Example/Bici",
    "https://ñandú.example/ruedas/ñ",
    "http://192.168.1.10/producto",
    // Una @ detrás del servidor no cambia adónde lleva.
    "https://tienda.example/@marca",
  ])("RF-LIS-25: admite http y https tal como se han escrito: %s", (url) => {
    expect(normalizeItemUrl(url)).toEqual(set(url));
  });

  it("RF-LIS-25: null, vacío o en blanco lo quita; los espacios de los lados no cuentan", () => {
    for (const value of [null, undefined, "", "  \n "]) expect(normalizeItemUrl(value)).toEqual(set(null));
    expect(normalizeItemUrl("  https://tienda.example/a \n")).toEqual(set("https://tienda.example/a"));
  });

  it.each([
    ["javascript", "javascript:alert(1)"],
    ["javascript en mayúsculas", "JavaScript:alert(1)"],
    ["javascript que contiene una web", "javascript://tienda.example/%0Aalert(1)"],
    ["javascript partido por un tabulador", "java\tscript:alert(1)"],
    ["data", "data:text/html,<script>alert(1)</script>"],
    ["vbscript", "vbscript:msgbox(1)"],
    ["file", "file:///etc/passwd"],
    ["ftp", "ftp://tienda.example/a"],
    ["blob", "blob:https://tienda.example/a"],
    ["ruta", "/h/otro"],
    ["sin protocolo", "tienda.example/a"],
    ["protocolo relativo", "//tienda.example/a"],
    ["una sola barra", "https:/tienda.example"],
    ["sin barras", "https:tienda.example"],
    ["sin servidor", "https://"],
    ["sin servidor, con ruta", "https:///ruta"],
    ["sin servidor, con consulta", "https://?a=1"],
    ["sin servidor, con ancla", "https://#a"],
    ["usuario que parece la tienda", "https://tienda.example@otro.example/"],
    ["usuario y contraseña", "https://ana:clave@tienda.example/"],
    ["usuario vacío", "https://@tienda.example/"],
    ["barra invertida en el servidor", "https://tienda.example\\@otro.example/"],
    ["barra invertida en la ruta", "https://tienda.example/a\\b"],
    ["espacio en el servidor", "https://tienda .example/"],
    ["espacio en la ruta", "https://tienda.example/a b"],
    ["espacio duro", "https://tienda.example/a\u00a0b"],
    ["salto de línea", "https://tienda.example/\njavascript:alert(1)"],
    ["carácter nulo", "https://tienda.example/\u0000"],
    ["control C1", "https://tienda.example/\u0085a"],
    ["comillas", 'https://tienda.example/"onclick="x'],
    ["ángulos", "https://tienda.example/<b>"],
  ])("RF-LIS-25: rechaza %s", (_, url) => {
    expect(normalizeItemUrl(url)).toEqual({ kind: "invalid" });
  });

  it("RF-LIS-25: hasta 2000 caracteres", () => {
    const url = "https://tienda.example/".padEnd(ITEM_URL_MAX, "a");
    expect(ITEM_URL_MAX).toBe(2000);
    expect(normalizeItemUrl(url)).toEqual(set(url));
    expect(normalizeItemUrl(`${url}a`)).toEqual({ kind: "invalid" });
  });
});

describe("RF-LIS-25 CA1: suma estimada", () => {
  it("RF-LIS-25 CA1: suma lo pendiente, una vez cada uno aunque lleve cantidad; lo marcado no cuenta", () => {
    const items = [
      { isChecked: false, estimatedPriceCents: 1250, quantity: "3" },
      { isChecked: false, estimatedPriceCents: 1, quantity: null },
      { isChecked: true, estimatedPriceCents: 99_999, quantity: null },
      { isChecked: false, estimatedPriceCents: null, quantity: null },
      { isChecked: false, quantity: null },
    ];
    expect(estimatedTotalCents(items)).toBe(1251);
  });

  it("RF-LIS-25 CA1: sin ningún precio pendiente no hay suma; con uno de cero, es cero", () => {
    expect(estimatedTotalCents([])).toBeNull();
    expect(estimatedTotalCents([{ isChecked: false, estimatedPriceCents: null }, { isChecked: true, estimatedPriceCents: 500 }])).toBeNull();
    expect(estimatedTotalCents([{ isChecked: false, estimatedPriceCents: 0 }])).toBe(0);
  });
});
