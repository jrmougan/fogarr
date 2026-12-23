// Servidor de correo FALSO para las pruebas de extremo a extremo: acepta por SMTP (solo en
// 127.0.0.1, sin cifrar) lo que envía fogarr, lo guarda en memoria y lo enseña por HTTP en otro
// puerto: `/health` y `/mails?to=<dirección>`. No entrega nada a nadie.
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";

const smtpPort = Number(process.env.E2E_SMTP_PORT ?? 3213);
const httpPort = Number(process.env.E2E_SMTP_HTTP_PORT ?? 3214);

/** @type {{ from: string, to: string[], subject: string, text: string, html: string }[]} */
const mails = [];

// Los mensajes se tratan como latin1 (un carácter, un byte) y solo se pasan a UTF-8 al final.
const utf8 = (binary) => Buffer.from(binary, "latin1").toString("utf8");
const quotedPrintable = (value) => value.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_all, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
const base64 = (value) => Buffer.from(value, "base64").toString("latin1");
const decodeWords = (value) =>
  utf8(
    value
      .replace(/\?=\s+=\?/g, "?==?")
      .replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_all, kind, data) => (kind.toLowerCase() === "b" ? base64(data) : quotedPrintable(data.replace(/_/g, " ")))),
  );

function headersOf(block) {
  const headers = new Map();
  for (const line of block.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  return headers;
}

/** La parte de ese tipo, ya decodificada; vacía si no la hay. */
function partOf(raw, type) {
  for (const section of raw.split(/\r\n--[^\r\n]+/)) {
    const split = section.indexOf("\r\n\r\n");
    if (split < 0) continue;
    const headers = headersOf(section.slice(0, split).replace(/^\r\n/, ""));
    if (!headers.get("content-type")?.startsWith(type)) continue;
    const body = section.slice(split + 4);
    const encoding = headers.get("content-transfer-encoding")?.toLowerCase();
    return utf8(encoding === "base64" ? base64(body) : encoding === "quoted-printable" ? quotedPrintable(body) : body);
  }
  return "";
}

const address = (line) => /<([^>]*)>/.exec(line)?.[1] ?? "";

const smtp = createServer((socket) => {
  let buffer = "";
  let data = false;
  let from = "";
  let to = [];
  const say = (line) => socket.write(`${line}\r\n`);
  socket.on("error", () => undefined);
  say("220 falso ESMTP");
  socket.on("data", (chunk) => {
    buffer += chunk.toString("latin1");
    for (;;) {
      const end = buffer.indexOf(data ? "\r\n.\r\n" : "\r\n");
      if (end < 0) return;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + (data ? 5 : 2));
      if (data) {
        data = false;
        const raw = line.replace(/\r\n\.\./g, "\r\n.");
        const headers = headersOf(raw.slice(0, raw.indexOf("\r\n\r\n")));
        mails.push({ from, to, subject: decodeWords(headers.get("subject") ?? ""), text: partOf(raw, "text/plain"), html: partOf(raw, "text/html") });
        say("250 aceptado");
        continue;
      }
      switch (line.slice(0, 4).toUpperCase()) {
        case "EHLO":
        case "HELO":
          say("250-falso\r\n250 8BITMIME");
          break;
        case "MAIL":
          from = address(line);
          to = [];
          say("250 bien");
          break;
        case "RCPT":
          to.push(address(line));
          say("250 bien");
          break;
        case "DATA":
          data = true;
          say("354 adelante");
          break;
        case "RSET":
        case "NOOP":
          say("250 bien");
          break;
        case "QUIT":
          say("221 adiós");
          socket.end();
          break;
        default:
          say("502 no lo conozco");
      }
    }
  });
});

const http = createHttpServer((request, response) => {
  const url = new URL(String(request.url), "http://127.0.0.1");
  const send = (status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (url.pathname === "/health") return send(smtp.listening ? 200 : 503, { ok: smtp.listening });
  if (url.pathname !== "/mails") return send(404, { error: "not found" });
  const to = url.searchParams.get("to")?.toLowerCase();
  send(200, to ? mails.filter((mail) => mail.to.some((recipient) => recipient.toLowerCase() === to)) : []);
});

smtp.listen(smtpPort, "127.0.0.1");
http.listen(httpPort, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
