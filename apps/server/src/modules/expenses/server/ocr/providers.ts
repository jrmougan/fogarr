import { ocrConfig, type OcrProviderSettings } from "@/core/config";
import { geminiProvider } from "./gemini";
import type { FetchLike } from "./http";
import { openAiCompatibleProvider, openRouterProvider } from "./openai-chat";
import type { ReceiptOcrProvider } from "./provider";

export function providerOf(settings: OcrProviderSettings, fetchImpl?: FetchLike): ReceiptOcrProvider {
  const extra = fetchImpl ? { fetch: fetchImpl } : {};
  switch (settings.id) {
    case "gemini":
      return geminiProvider({ apiKey: settings.apiKey, model: settings.model, ...extra });
    case "openrouter":
      return openRouterProvider({ apiKey: settings.apiKey, model: settings.model, ...extra });
    case "openai-compatible":
      return openAiCompatibleProvider({ baseUrl: settings.baseUrl, apiKey: settings.apiKey, model: settings.model, ...extra });
  }
}

/**
 * Proveedores configurados en el entorno (`FOGARR_OCR_PROVIDER`), en orden. Vacío = OCR
 * desactivado. No hay ningún proveedor «de prueba» ni forma de cambiarlos por HTTP: salen
 * solo del entorno validado al arrancar.
 */
export function configuredProviders(): ReceiptOcrProvider[] {
  return ocrConfig()
    .providers.map((settings) => providerOf(settings))
    .filter((provider) => provider.isConfigured());
}
