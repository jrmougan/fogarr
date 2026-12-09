import { cn } from "@/ui";

/**
 * Punto del color de una categoría o una etiqueta. El color es un dato (`#rrggbb`) y la web
 * no admite estilos en línea (CSP `style-src 'self'`): se pinta con el atributo `fill` de
 * SVG, que no es un estilo.
 */
export function ColorDot({ color, size = 12, className }: { color: string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className={cn("shrink-0", className)}>
      <circle cx="6" cy="6" r="6" fill={/^#[0-9a-f]{6}$/i.test(color) ? color : "currentColor"} />
    </svg>
  );
}
