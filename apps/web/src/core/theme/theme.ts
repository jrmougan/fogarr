/**
 * Tema de la web (RF-NUC-69): claro u oscuro según el sistema, con conmutador manual.
 *
 * - `system` (por defecto): no se guarda nada y `<html>` no lleva `data-theme`; la hoja de
 *   estilos decide con `prefers-color-scheme`, sin JavaScript.
 * - `light` / `dark`: se guarda en ESTE navegador y `<html data-theme="…">` manda sobre el
 *   sistema. Al recargar lo aplica `public/theme.js` antes del primer pintado.
 *
 * La preferencia es del navegador, no de la cuenta: el servidor no la conoce.
 */
export const THEME_STORAGE_KEY = "fogarr_theme";

export const THEME_PREFERENCES = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEME_PREFERENCES as readonly string[]).includes(value);
}

const listeners = new Set<() => void>();

/** Preferencia guardada en este navegador; cualquier otro valor (o ninguno) es `system`. */
export function getThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system"; // almacenamiento bloqueado (modo privado estricto)
  }
}

/** Refleja la preferencia en `<html>`: con `system` se quita el atributo y manda el sistema. */
export function applyTheme(preference: ThemePreference): void {
  const root = document.documentElement;
  if (preference === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", preference);
}

/** Guarda la preferencia en este navegador y la aplica sin recargar la página. */
export function chooseTheme(preference: ThemePreference): void {
  try {
    if (preference === "system") window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Almacenamiento bloqueado: el tema vale hasta recargar.
  }
  applyTheme(preference);
  for (const listener of listeners) listener();
}

/** Suscripción para `useSyncExternalStore`: avisa cuando cambia la preferencia. */
export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
