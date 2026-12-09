import type { OcrProviderId } from "@fogarr/module-expenses/domain/types";

// Puerto de los proveedores de OCR (docs/spec/02-gastos.md, apartado 5.4). El servicio de
// escaneos solo conoce esta interfaz: los adaptadores HTTP viven al lado y las pruebas
// inyectan los suyos. Ningún adaptador recibe una URL de la petición del usuario: la única
// URL configurable (`openai-compatible`) la pone el administrador por entorno.

export type JsonSchema = Record<string, unknown>;

export interface OcrExtractInput {
  /** Bytes de la imagen, ya en el formato que dice `mimeType`. */
  image: Buffer;
  mimeType: "image/webp" | "image/jpeg";
  prompt: string;
  /** Esquema estricto del apartado 5.4; cada adaptador lo adapta a su proveedor. */
  schema: JsonSchema;
  /** Se aborta por tiempo agotado o porque el cliente canceló. */
  signal: AbortSignal;
}

export interface ReceiptOcrProvider {
  id: OcrProviderId;
  /** Modelo configurado (para la trazabilidad, RF-GAS-30). */
  model: string;
  /** Formato de imagen que este proveedor recibe por defecto (RF-GAS-22 CA6). */
  defaultImageFormat: "webp" | "jpeg";
  isConfigured(): boolean;
  /** Devuelve el TEXTO bruto del modelo. Es entrada no fiable: lo valida el dominio. */
  extract(input: OcrExtractInput): Promise<string>;
}

/**
 * Códigos de fallo de un proveedor. Nunca llevan contenido: son los únicos datos de un
 * intento fallido que se guardan en `expenses_receipt_scan.attempts`.
 */
export type OcrFailureCode =
  | `HTTP_${number}`
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "RESPONSE_TOO_LARGE"
  | "INVALID_ENVELOPE"
  | "EMPTY_RESPONSE"
  | "TOO_LARGE"
  | "INVALID_JSON"
  | "INVALID_SHAPE"
  | "TOTAL_WITHOUT_LINES";

/**
 * Fallo de un proveedor. El mensaje es fijo (el código): NO incluye el mensaje del error
 * original de `fetch` ni nada de la petición, que lleva la clave y la imagen. `bodyExcerpt`
 * solo existe para respuestas HTTP de error y llega ya saneado (`sanitizeErrorBody`).
 */
export class OcrProviderError extends Error {
  constructor(
    readonly code: OcrFailureCode,
    readonly httpStatus: number | null = null,
    readonly bodyExcerpt: string | null = null,
  ) {
    super(`Fallo del proveedor de OCR: ${code}`);
    this.name = "OcrProviderError";
  }
}
