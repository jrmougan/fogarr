// API pública de `@fogarr/core/i18n`. Los mensajes se importan por su subruta:
// `@fogarr/core/i18n/messages/es.json` (espacios `core`, `common` y `errors`).
export * from "./locales";

export type MessageTree = { [key: string]: string | MessageTree };

/**
 * Fusiona árboles de mensajes (núcleo + módulos). Las claves que falten en un idioma
 * recurren a `es`: se pasa primero el árbol en español y después el del idioma.
 */
export function mergeMessages(...trees: MessageTree[]): MessageTree {
  const result: MessageTree = {};
  for (const tree of trees) {
    for (const [key, value] of Object.entries(tree)) {
      const current = result[key];
      result[key] =
        typeof value === "object" && typeof current === "object"
          ? mergeMessages(current, value)
          : typeof value === "object"
            ? mergeMessages(value)
            : value;
    }
  }
  return result;
}
