import { useMemo } from "react";
import { encode } from "uqr";
import { cn } from "./cn";

export interface QrCodeProps {
  /** Texto que codifica el código. */
  value: string;
  /** Nombre accesible de la imagen. */
  label: string;
  className?: string;
}

/** Trazo SVG de los módulos oscuros de una matriz QR: un cuadrado de lado 1 por módulo. */
export function qrPath(modules: readonly (readonly boolean[])[]): string {
  let path = "";
  modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`;
    });
  });
  return path;
}

/**
 * Código QR como SVG (RF-NUC-154). `uqr` solo calcula la matriz; el dibujo es un `<path>`
 * con atributos de presentación: ni `<style>`, ni estilos en línea, ni imágenes `data:`, así
 * que no choca con la política de seguridad de contenido. Siempre negro sobre blanco, con su
 * margen de 4 módulos, también con el tema oscuro: es lo que leen las cámaras.
 */
export function QrCode({ value, label, className }: QrCodeProps) {
  const { size, path } = useMemo(() => {
    const code = encode(value, { ecc: "M", border: 4 });
    return { size: code.size, path: qrPath(code.data) };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className={cn("aspect-square w-full max-w-64 rounded-card", className)}
      data-testid="qr-code"
      data-content={value}
    >
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
