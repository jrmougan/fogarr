import { ValidationError } from "@fogarr/core/kernel";

/** `character_not_in_repertoire` (el carácter nulo) y `untranslatable_character` (el nulo dentro de un JSON). */
const NOT_A_TEXT = new Set<unknown>(["22021", "22P05"]);

/**
 * Un texto que PostgreSQL no puede guardar (lleva un carácter nulo o medio emoji) es un dato no válido
 * de quien lo envía, no un fallo del servidor: `VALIDATION_ERROR`. Cualquier otro error, `null`.
 *
 * Se decide con el error de la base de datos, y no mirando la entrada, porque hay campos que limpian
 * esos caracteres y los admiten (los datos de un ticket, el título de un adjunto).
 */
export function unstorableText(error: unknown): ValidationError | null {
  const failure = error as { code?: unknown; detail?: unknown } | null | undefined;
  // `invalid_text_representation` es más amplio: solo cuenta si es por medio par suplente en un JSON.
  const halfEmoji = failure?.code === "22P02" && typeof failure.detail === "string" && failure.detail.includes("surrogate");
  return NOT_A_TEXT.has(failure?.code) || halfEmoji ? new ValidationError("El texto lleva un carácter que no se puede guardar") : null;
}
