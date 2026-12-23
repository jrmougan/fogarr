import { createServer, type AddressInfo, type Socket } from "node:net";

/** Un correo recibido por el servidor falso, tal como llegó. */
export interface ReceivedMail {
  from: string;
  to: string[];
  /** Cabeceras desplegadas, con el nombre en minúsculas. */
  headers: Map<string, string>;
  raw: string;
  text: string;
  html: string;
}

export interface FakeSmtp {
  port: number;
  mails: ReceivedMail[];
  /** Conexiones aceptadas, también las que no acabaron en un correo. */
  connections: number;
  /** Lo que recibió antes de cifrar o autenticar: aquí no puede haber ninguna clave si se exige TLS. */
  commands: string[];
  /** Respuesta a un comando en lugar de la normal (`RCPT TO:<…>` → `550 no`); `"hang"` no contesta; `null`, la normal. */
  reply: (command: string) => string | null;
  close(): Promise<void>;
}

const decodeWords = (value: string) =>
  value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_all, kind: string, data: string) =>
      kind.toLowerCase() === "b" ? Buffer.from(data, "base64").toString("utf8") : quotedPrintable(data.replace(/_/g, " ")),
    );

function quotedPrintable(value: string): string {
  const bytes: number[] = [];
  const body = value.replace(/=\r?\n/g, "");
  for (let index = 0; index < body.length; index += 1) {
    const hex = body[index] === "=" ? body.slice(index + 1, index + 3) : "";
    if (/^[0-9A-F]{2}$/i.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      index += 2;
    } else bytes.push(...Buffer.from(body[index] ?? "", "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

function headersOf(block: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of block.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.set(line.slice(0, colon).toLowerCase(), decodeWords(line.slice(colon + 1).trim()));
  }
  return headers;
}

function partOf(raw: string, type: string): string {
  for (const section of raw.split(/\r\n--[^\r\n]+/)) {
    const split = section.indexOf("\r\n\r\n");
    const headers = headersOf(section.slice(0, split).replace(/^\r\n/, ""));
    if (split < 0 || !headers.get("content-type")?.startsWith(type)) continue;
    const body = section.slice(split + 4);
    const encoding = headers.get("content-transfer-encoding")?.toLowerCase();
    return encoding === "base64" ? Buffer.from(body, "base64").toString("utf8") : encoding === "quoted-printable" ? quotedPrintable(body) : body;
  }
  return "";
}

/** Servidor SMTP FALSO, solo en 127.0.0.1 y sin TLS: guarda lo que recibe y no entrega nada a nadie. */
export async function startFakeSmtp(): Promise<FakeSmtp> {
  const sockets = new Set<Socket>();
  const fake: FakeSmtp = { port: 0, mails: [], connections: 0, commands: [], reply: () => null, close: async () => undefined };
  const server = createServer((socket) => {
    fake.connections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = "";
    let data = false;
    let from = "";
    let to: string[] = [];
    const say = (line: string) => void socket.write(`${line}\r\n`);
    const answer = (command: string, normal: string): boolean => {
      const custom = fake.reply(command);
      if (custom === "hang") return false;
      say(custom ?? normal);
      return custom === null || /^[23]/.test(custom);
    };
    answer("CONNECT", "220 falso ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (data) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end < 0) return;
          const raw = buffer.slice(0, end).replace(/\r\n\.\./g, "\r\n.");
          buffer = buffer.slice(end + 5);
          data = false;
          if (answer("MESSAGE", "250 aceptado")) {
            fake.mails.push({ from, to, raw, headers: headersOf(raw.slice(0, raw.indexOf("\r\n\r\n"))), text: partOf(raw, "text/plain"), html: partOf(raw, "text/html") });
          }
          continue;
        }
        const end = buffer.indexOf("\r\n");
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        fake.commands.push(line);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === "EHLO" || verb === "HELO") {
          [from, to] = ["", []];
          answer(line, "250-falso\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME");
        } else if (verb === "AUTH") answer(line, "235 dentro");
        else if (verb === "MAIL") {
          if (answer(line, "250 bien")) from = /<([^>]*)>/.exec(line)?.[1] ?? "";
        } else if (verb === "RCPT") {
          if (answer(line, "250 bien")) to = [...to, /<([^>]*)>/.exec(line)?.[1] ?? ""];
        } else if (verb === "DATA") data = answer(line, "354 adelante");
        else if (verb === "QUIT") {
          say("221 adiós");
          socket.end();
        } else if (verb === "RSET" || verb === "NOOP") answer(line, "250 bien");
        else answer(line, "502 no lo conozco");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.port = (server.address() as AddressInfo).port;
  fake.close = async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return fake;
}
