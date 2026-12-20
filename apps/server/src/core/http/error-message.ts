import type { Translate } from "@/core/i18n";

/**
 * Texto de un error de dominio para quien llama (API y MCP). Sale de `errors.<CODE>` del núcleo
 * y, si no está ahí, de `<módulo>.errors.<CODE>`: los códigos propios de un módulo viven en sus
 * mensajes. Nunca el mensaje interno del error.
 */
export function domainErrorMessage(t: Translate, code: string, moduleId?: string): string {
  const keys = [`errors.${code}`, ...(moduleId && moduleId !== "core" ? [`${moduleId}.errors.${code}`] : [])];
  return keys.map((key) => [key, t(key)] as const).find(([key, text]) => text !== key)?.[1] ?? t("errors.unknown");
}
