import type { MailErrorCode } from "@fogarr/core/contract";

/**
 * Un correo que no ha salido. Lleva SOLO un código: lo que responde un servidor SMTP repite a menudo
 * la dirección del destinatario, y a veces el usuario, así que ni se guarda ni se registra.
 */
export class MailError extends Error {
  constructor(
    readonly code: MailErrorCode,
    /** Puede salir bien más tarde. */
    readonly retryable: boolean,
    /** Puede que SÍ haya salido: el servidor aceptó la conexión y dejó de contestar. Repetirlo puede duplicarlo. */
    readonly uncertain = false,
  ) {
    super(`correo no enviado: ${code}`);
    this.name = "MailError";
  }

  /** ¿Es culpa del servicio, y no de este destinatario? Entonces no tiene sentido seguir con los demás. */
  get serviceDown(): boolean {
    return this.code !== "RECIPIENT_REJECTED";
  }
}

const field = (error: unknown, name: string): unknown => (typeof error === "object" && error !== null ? (error as Record<string, unknown>)[name] : undefined);

/**
 * ¿Rechaza al destinatario porque no nos deja enviar (falta entrar, o no reenvía a otros dominios), y no
 * porque esa dirección no exista? Es la configuración, y les pasa a todos.
 */
const isRelayRefusal = (status: number, response: unknown): boolean => status === 530 || /\b[45]\.7\.\d|relay|authenticat/i.test(String(response ?? ""));

/** Traduce un error de `nodemailer` a los códigos de fogarr. */
export function mailErrorOf(error: unknown): MailError {
  if (error instanceof MailError) return error;
  const code = String(field(error, "code") ?? "");
  const command = String(field(error, "command") ?? "");
  const status = Number(field(error, "responseCode"));
  // 4xx es «ahora no» en SMTP; 5xx, «no».
  const permanent = status >= 500 && status < 600;
  switch (code) {
    case "ETLS":
    case "EREQUIRETLS":
      return new MailError("TLS", true);
    case "EAUTH":
    case "ENOAUTH":
      return new MailError("AUTH", true);
    case "ETIMEDOUT":
      return new MailError("TIMEOUT", true);
    case "EENVELOPE":
      if (command.startsWith("RCPT") && isRelayRefusal(status, field(error, "response"))) return new MailError("REJECTED", true);
      if (command.startsWith("RCPT")) return new MailError("RECIPIENT_REJECTED", !permanent);
      if (command.startsWith("MAIL")) return new MailError("SENDER_REJECTED", true); // es la configuración, no este correo
      return new MailError("REJECTED", !permanent);
    case "EMESSAGE":
      return new MailError("REJECTED", !permanent);
    case "ESOCKET":
      // Un certificado que no vale llega como error del socket, con el código de OpenSSL dentro.
      return new MailError(/certificate|self.signed|altname|\bSSL\b|\bTLS\b/i.test(String(field(error, "message") ?? "")) ? "TLS" : "CONNECTION", true);
    case "ECONNECTION":
    case "EDNS":
    case "EPROTOCOL":
      return new MailError("CONNECTION", true);
    default:
      return new MailError("UNEXPECTED", true);
  }
}
