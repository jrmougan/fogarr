// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { encode } from "uqr";
import { QrCode, qrPath } from "./qr-code";

describe("QrCode", () => {
  const value = "fogarr://pair?server=https%3A%2F%2Fcasa.ejemplo.org&code=ABCD2345";

  it("RF-NUC-154 (QR en la web): dibuja un cuadrado por cada módulo oscuro de la matriz, con su margen, en negro sobre blanco", () => {
    const { data, size } = encode(value, { ecc: "M", border: 4 });
    const dark = data.flat().filter(Boolean).length;
    const { container } = render(<QrCode value={value} label="Código QR" />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("viewBox")).toBe(`0 0 ${size} ${size}`);
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("aria-label")).toBe("Código QR");
    const path = container.querySelector("path")?.getAttribute("d") ?? "";
    expect(path).toBe(qrPath(data));
    expect(path.match(/M/g)).toHaveLength(dark);
    // El margen de 4 módulos queda vacío: ningún cuadrado en las cuatro primeras filas.
    expect(path).not.toMatch(/M\d+ [0-3]h/);
    expect(container.querySelector("rect")?.getAttribute("fill")).toBe("#ffffff");
    expect(container.querySelector("path")?.getAttribute("fill")).toBe("#000000");
    // Otro contenido, otro dibujo.
    expect(qrPath(encode(`${value}X`, { ecc: "M", border: 4 }).data)).not.toBe(path);
  });

  it("no inyecta estilos ni scripts: la política de seguridad de contenido de la web no admite ninguno", () => {
    const { container } = render(<QrCode value={value} label="Código QR" />);
    expect(container.querySelector("style, script, image, foreignObject")).toBeNull();
    expect(container.querySelector("[style]")).toBeNull();
    expect(document.head.querySelector("style")).toBeNull();
  });
});
