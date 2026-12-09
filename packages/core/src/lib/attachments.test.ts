import { describe, expect, it } from "vitest";
import { downloadFileName, fitWithin, sanitizeFileName } from "./attachments";

describe("sanitizeFileName", () => {
  it("RF-NUC-70 (nombre saneado): de una ruta se queda con el último segmento y nunca devuelve barras ni `..`", () => {
    const hostile: Array<[string, string]> = [
      ["../../etc/passwd", "passwd"],
      ["..\\..\\windows\\system32\\cmd.exe", "cmd.exe"],
      ["/etc/shadow", "shadow"],
      ["C:\\Users\\ana\\ticket.jpg", "ticket.jpg"],
      ["..", "adjunto"],
      ["../", "adjunto"],
      ["./.././..", "adjunto"],
      ["....//....//foto.png", "foto.png"],
      ["foto.jpg/..", "adjunto"],
      ["", "adjunto"],
      ["   ", "adjunto"],
      [".htaccess", "htaccess"],
      ["foto.jpg.", "foto.jpg"],
    ];
    for (const [input, expected] of hostile) {
      const result = sanitizeFileName(input);
      expect(result, input).toBe(expected);
      expect(result, input).not.toMatch(/[\\/]/);
      expect(result, input).not.toBe("..");
    }
  });

  it("RF-NUC-70 (nombre saneado): quita bytes nulos, caracteres de control, marcas de dirección del texto y los reservados", () => {
    expect(sanitizeFileName("ticket\u0000.jpg")).toBe("ticket.jpg");
    expect(sanitizeFileName("fac\r\ntura\t.pdf")).toBe("factura.pdf");
    // Con U+202E, «factura‮fdp.exe» se pintaría como «facturaexe.pdf».
    expect(sanitizeFileName("factura\u202efdp.exe")).toBe("facturafdp.exe");
    expect(sanitizeFileName('<img src=x onerror="alert(1)">.png')).toBe("_img src=x onerror=_alert(1)__.png");
    expect(sanitizeFileName("a\u200bb\ufeffc.pdf")).toBe("abc.pdf");
  });

  it("RF-NUC-70 (nombre saneado): acota la longitud conservando la extensión y sin partir caracteres", () => {
    const long = sanitizeFileName(`${"ñ".repeat(5000)}.pdf`);
    expect(Array.from(long)).toHaveLength(120);
    expect(long.endsWith(".pdf")).toBe(true);
    expect(Array.from(sanitizeFileName("😀".repeat(500)))).toHaveLength(120);
    expect(sanitizeFileName("x".repeat(300), 20)).toBe("x".repeat(20));
  });

  it("conserva los nombres normales, con tildes y espacios", () => {
    expect(sanitizeFileName("Póliza del coche 2026.pdf")).toBe("Póliza del coche 2026.pdf");
    expect(sanitizeFileName("  ticket   mercado.JPG ")).toBe("ticket mercado.JPG");
  });
});

describe("downloadFileName", () => {
  it("RF-NUC-71 (nombre de descarga): lleva siempre la extensión del tipo almacenado, no la que dijo el cliente", () => {
    expect(downloadFileName("foto.jpg", "image/webp")).toBe("foto.webp");
    expect(downloadFileName("informe.html", "application/pdf")).toBe("informe.pdf");
    expect(downloadFileName("../../x.svg", "image/webp")).toBe("x.webp");
    expect(downloadFileName("", "application/pdf")).toBe("adjunto.pdf");
    expect(Array.from(downloadFileName("y".repeat(900), "image/webp")).length).toBeLessThanOrEqual(120);
  });
});

describe("fitWithin", () => {
  it("RF-NUC-73 (reescalado previo en la web): reduce el lado mayor a 2560 px conservando la proporción y nunca amplía", () => {
    expect(fitWithin(8000, 6000, 2560)).toEqual({ width: 2560, height: 1920, resized: true });
    expect(fitWithin(3000, 4000, 2560)).toEqual({ width: 1920, height: 2560, resized: true });
    expect(fitWithin(800, 600, 2560)).toEqual({ width: 800, height: 600, resized: false });
    expect(fitWithin(2560, 2560, 2560)).toEqual({ width: 2560, height: 2560, resized: false });
    expect(fitWithin(100_000, 1, 2560)).toEqual({ width: 2560, height: 1, resized: true });
    expect(() => fitWithin(0, 10, 2560)).toThrow(RangeError);
  });
});
