import { createTransport } from "nodemailer";
import { z } from "zod";
import type { MailEnv } from "@/core/config";
import type { ComposedMail } from "./compose";
import { MailError, mailErrorOf } from "./errors";

/** Lo que sale hacia el servidor SMTP. UN destinatario por correo: nadie ve la dirección de otro. */
export interface OutgoingMail extends ComposedMail {
  to: string;
}

export interface MailTransport {
  /** Lanza `MailError`, y nada más. */
  send(mail: OutgoingMail, options?: { signal?: AbortSignal | undefined }): Promise<void>;
}

/** UNA dirección. `nodemailer` partiría en dos una con una coma, también en el sobre. */
const addressSchema = z.email().max(254);

const CONNECT_TIMEOUT_MS = 8_000;
/** Un servidor con antivirus puede tardar en aceptar un mensaje: cortar antes lo enviaría dos veces. */
const SOCKET_TIMEOUT_MS = 60_000;
/** Plazo TOTAL de un envío: los de `nodemailer` son por paso, y un servidor lento los reinicia. */
export const SEND_TIMEOUT_MS = 75_000;

/**
 * Adaptador SMTP. Una conexión por correo, sin reserva: son pocos y así no queda nada abierto. El
 * certificado se comprueba siempre; con `starttls`, si el servidor no cifra, no se envía ni la clave.
 */
export function createSmtpTransport(env: MailEnv, options: { timeoutMs?: number; connectTimeoutMs?: number } = {}): MailTransport {
  const connectTimeout = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  return {
    async send(mail, { signal } = {}) {
      if (!addressSchema.safeParse(mail.to).success) throw new MailError("RECIPIENT_REJECTED", false);
      if (signal?.aborted) throw new MailError("TIMEOUT", true);
      const transport = createTransport({
        host: env.host,
        port: env.port,
        secure: env.tls === "implicit",
        requireTLS: env.tls === "starttls",
        ignoreTLS: env.tls === "off",
        ...(env.auth ? { auth: { user: env.auth.user, pass: env.auth.password.reveal() } } : {}),
        connectionTimeout: connectTimeout,
        greetingTimeout: connectTimeout,
        socketTimeout: SOCKET_TIMEOUT_MS,
        logger: false,
        debug: false,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      const startedAt = performance.now();
      let timer: NodeJS.Timeout | undefined;
      let abort: (() => void) | undefined;
      const deadline = new Promise<never>((_resolve, reject) => {
        const expire = () => reject(new MailError("TIMEOUT", true));
        timer = setTimeout(expire, options.timeoutMs ?? SEND_TIMEOUT_MS);
        abort = expire;
        signal?.addEventListener("abort", expire, { once: true });
      });
      const sending = transport.sendMail({
        from: { name: env.from.name ?? "", address: env.from.address },
        // Como objeto: un texto se interpretaría como una LISTA de direcciones.
        to: { name: "", address: mail.to },
        envelope: { from: env.from.address, to: [mail.to] },
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        // Que nadie conteste «estoy de vacaciones» a un aviso automático.
        headers: { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" },
      });
      // Si vence el plazo, su fallo posterior ya no le importa a nadie.
      sending.catch(() => undefined);
      try {
        await Promise.race([sending, deadline]);
      } catch (error) {
        const failure = mailErrorOf(error);
        // Pasados los plazos de conexión y saludo, lo que no contesta es un servidor que ya estaba recibiendo.
        const wasTalking = performance.now() - startedAt > 2 * connectTimeout;
        throw failure.code === "TIMEOUT" && wasTalking ? new MailError("TIMEOUT", true, true) : failure;
      } finally {
        clearTimeout(timer);
        if (abort) signal?.removeEventListener("abort", abort);
        transport.close();
      }
    },
  };
}
