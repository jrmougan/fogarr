// Interfaz del envío push (docs/arquitectura/05-clientes-y-api.md, apartado 5.5): hoy solo
// existe el servicio push de Expo; un relé propio o UnifiedPush serían otras implementaciones.

/**
 * Un aviso para UN dispositivo. Es exactamente lo que sale del servidor hacia el tercero:
 * el *token* push, un título, un cuerpo y los datos para abrir el destino. Nunca
 * credenciales, identificadores de usuario ni la dirección del servidor (RF-NUC-91 c).
 */
export interface PushMessage {
  /** *Token* push del dispositivo (secreto). */
  to: string;
  title: string;
  body: string;
  /** `{ notificationId, path }` de un aviso; vacío en el aviso de prueba. */
  data: Record<string, string>;
}

/** Resultado de un mensaje: el servicio lo ha aceptado (con su justificante) o lo rechaza. */
export type PushTicket = { ok: true; id: string } | { ok: false; error: string };

/** Recibo de entrega de un justificante. */
export type PushReceipt = { ok: true } | { ok: false; error: string };

/** El dispositivo ya no admite avisos (aplicación desinstalada o *token* caducado): se borra su *token*. */
export const DEVICE_NOT_REGISTERED = "DeviceNotRegistered";

export interface PushProvider {
  /** Cuántos mensajes admite una llamada a `send`. */
  readonly batchSize: number;
  /** Cuántos justificantes admite una llamada a `receipts`. */
  readonly receiptsBatchSize: number;
  /**
   * Envía hasta `batchSize` mensajes. Devuelve un resultado por mensaje, en el mismo orden.
   * Si falla la petición entera lanza `PushHttpError` (`retryable` dice si es pasajero).
   */
  send(messages: readonly PushMessage[], signal?: AbortSignal): Promise<PushTicket[]>;
  /** Recibos de hasta `receiptsBatchSize` justificantes; los que aún no existen no aparecen. */
  receipts(ids: readonly string[], signal?: AbortSignal): Promise<Map<string, PushReceipt>>;
}
