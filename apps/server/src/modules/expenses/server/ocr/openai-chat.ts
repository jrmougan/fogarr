import type { Secret } from "@/core/config";
import { OCR_MAX_OUTPUT_TOKENS, OCR_TEMPERATURE } from "./gemini";
import { postJson, type FetchLike } from "./http";
import { OcrProviderError, type OcrExtractInput, type ReceiptOcrProvider } from "./provider";

export const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1";

/** Petición `chat/completions` con la imagen como `data:` URL y la salida JSON forzada con el esquema estricto. */
function chatBody(model: string, input: OcrExtractInput, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model,
    temperature: OCR_TEMPERATURE,
    max_tokens: OCR_MAX_OUTPUT_TOKENS,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: input.prompt },
          { type: "image_url", image_url: { url: `data:${input.mimeType};base64,${input.image.toString("base64")}` } },
        ],
      },
    ],
    response_format: { type: "json_schema", json_schema: { name: "receipt", strict: true, schema: input.schema } },
    ...extra,
  };
}

/** Texto del primer mensaje: una cadena o una lista de partes de texto. */
function textOfChat(reply: unknown): string {
  const choices = (reply as { choices?: unknown } | null)?.choices;
  if (!Array.isArray(choices) || choices.length === 0) throw new OcrProviderError("EMPTY_RESPONSE");
  const content = (choices[0] as { message?: { content?: unknown } } | null)?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => ((part as { text?: unknown } | null)?.text)).filter((text): text is string => typeof text === "string").join("");
  throw new OcrProviderError("EMPTY_RESPONSE");
}

export interface OpenRouterOptions {
  apiKey: Secret;
  model: string;
  fetch?: FetchLike;
  /** Solo para pruebas: el anfitrión real es fijo. */
  endpoint?: string;
}

/**
 * OpenRouter. La clave va en `Authorization`. Se le exige `data_collection: "deny"`: solo
 * enruta a proveedores que no conservan ni entrenan con los datos (RF-GAS-22 CA5).
 */
export function openRouterProvider(options: OpenRouterOptions): ReceiptOcrProvider {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const endpoint = options.endpoint ?? OPENROUTER_ENDPOINT;
  return {
    id: "openrouter",
    model: options.model,
    defaultImageFormat: "webp",
    isConfigured: () => options.apiKey.reveal().length > 0,
    async extract(input) {
      const key = options.apiKey.reveal();
      const reply = await postJson({
        fetch: fetchImpl,
        url: `${endpoint}/chat/completions`,
        headers: { authorization: `Bearer ${key}` },
        body: chatBody(options.model, input, { provider: { data_collection: "deny" } }),
        signal: input.signal,
        secrets: [key],
      });
      return textOfChat(reply);
    },
  };
}

export interface OpenAiCompatibleOptions {
  /** URL base puesta por el ADMINISTRADOR en `FOGARR_OCR_BASE_URL` (validada al arrancar). */
  baseUrl: string;
  apiKey: Secret | null;
  model: string;
  fetch?: FetchLike;
}

/**
 * Cualquier servidor compatible con la API de OpenAI (p. ej. un modelo local con Ollama).
 * Recibe JPEG por defecto: no todos aceptan WebP (RF-GAS-22 CA6). La clave es opcional.
 */
export function openAiCompatibleProvider(options: OpenAiCompatibleOptions): ReceiptOcrProvider {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  return {
    id: "openai-compatible",
    model: options.model,
    defaultImageFormat: "jpeg",
    isConfigured: () => baseUrl.length > 0 && options.model.length > 0,
    async extract(input) {
      const key = options.apiKey?.reveal() ?? "";
      const reply = await postJson({
        fetch: fetchImpl,
        url: `${baseUrl}/chat/completions`,
        headers: key.length > 0 ? { authorization: `Bearer ${key}` } : {},
        body: chatBody(options.model, input),
        signal: input.signal,
        secrets: [key],
      });
      return textOfChat(reply);
    },
  };
}
