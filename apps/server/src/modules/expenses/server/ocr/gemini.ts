import { withoutAdditionalProperties } from "@fogarr/module-expenses/domain/receipt-scan";
import type { Secret } from "@/core/config";
import { postJson, type FetchLike } from "./http";
import { OcrProviderError, type OcrExtractInput, type ReceiptOcrProvider } from "./provider";

export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta";
export const OCR_TEMPERATURE = 0.1;
export const OCR_MAX_OUTPUT_TOKENS = 8192;

export interface GeminiOptions {
  apiKey: Secret;
  model: string;
  fetch?: FetchLike;
  /** Solo para pruebas: el anfitrión real es fijo. */
  endpoint?: string;
}

/**
 * Gemini por HTTP directo (`generateContent`), sin SDK. La clave viaja en la cabecera
 * `x-goog-api-key`, NUNCA en la URL (RF-GAS-22 CA5). El esquema se envía sin ninguna clave
 * `additionalProperties`: su `responseSchema` responde 400 si la ve (apartado 5.4).
 */
export function geminiProvider(options: GeminiOptions): ReceiptOcrProvider {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const endpoint = options.endpoint ?? GEMINI_ENDPOINT;
  return {
    id: "gemini",
    model: options.model,
    defaultImageFormat: "webp",
    isConfigured: () => options.apiKey.reveal().length > 0,
    async extract(input: OcrExtractInput): Promise<string> {
      const key = options.apiKey.reveal();
      const reply = await postJson({
        fetch: fetchImpl,
        url: `${endpoint}/models/${encodeURIComponent(options.model)}:generateContent`,
        headers: { "x-goog-api-key": key },
        body: {
          contents: [{ role: "user", parts: [{ text: input.prompt }, { inlineData: { mimeType: input.mimeType, data: input.image.toString("base64") } }] }],
          generationConfig: {
            temperature: OCR_TEMPERATURE,
            maxOutputTokens: OCR_MAX_OUTPUT_TOKENS,
            responseMimeType: "application/json",
            responseSchema: withoutAdditionalProperties(input.schema),
          },
        },
        signal: input.signal,
        secrets: [key],
      });
      return textOfGemini(reply);
    },
  };
}

/** Texto de la primera candidata. Una respuesta sin candidatas (bloqueada, vacía) es un fallo. */
function textOfGemini(reply: unknown): string {
  const candidates = (reply as { candidates?: unknown } | null)?.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) throw new OcrProviderError("EMPTY_RESPONSE");
  const parts = (candidates[0] as { content?: { parts?: unknown } } | null)?.content?.parts;
  if (!Array.isArray(parts)) throw new OcrProviderError("EMPTY_RESPONSE");
  return parts.map((part) => ((part as { text?: unknown } | null)?.text)).filter((text): text is string => typeof text === "string").join("");
}
