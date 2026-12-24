import { normalizeItemUrl } from "@fogarr/module-lists/domain/wish";

/**
 * Enlace de un deseo listo para pintar (RF-LIS-25 CA3), con el servidor al que lleva a la vista. `null`
 * si no lo hay o no es una dirección web: lo escribe una persona y un `javascript:` no debe llegar a un `href`.
 */
export function itemLink(url: string | null | undefined): { href: string; host: string } | null {
  const checked = normalizeItemUrl(url);
  if (checked.kind === "invalid" || checked.url === null) return null;
  try {
    return { href: checked.url, host: new URL(checked.url).host };
  } catch {
    return null;
  }
}
