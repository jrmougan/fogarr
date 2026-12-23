import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:tls";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Secret, type MailEnv } from "@/core/config";
import { startFakeSmtp, type FakeSmtp } from "@/core/testing/smtp";
import { composeMail } from "./compose";
import { MailError } from "./errors";
import { createSmtpTransport } from "./transport";

const PASSWORD = "clave-del-correo";
let smtp: FakeSmtp;
beforeEach(async () => {
  smtp = await startFakeSmtp();
});
afterEach(() => smtp.close());

const envOf = (overrides: Partial<MailEnv> = {}): MailEnv => ({
  host: "127.0.0.1",
  port: smtp.port,
  tls: "off",
  auth: { user: "fogarr", password: new Secret(PASSWORD) },
  from: { name: "Casa, «Ñ»", address: "fogarr@casa.example" },
  ...overrides,
});
const mail = (to = "ana@casa.example", subject = "Hola, ñandú") => ({ to, ...composeMail({ subject, title: "Título" }, "es") });

async function failureOf(sending: Promise<void>): Promise<MailError> {
  const error = await sending.then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(MailError);
  return error as MailError;
}

describe("createSmtpTransport", () => {
  it("RF-NUC-92: envía texto y HTML a un único destinatario, como aviso automático", async () => {
    await createSmtpTransport(envOf()).send(mail());
    expect(smtp.mails).toHaveLength(1);
    const [received] = smtp.mails;
    expect(received).toMatchObject({ from: "fogarr@casa.example", to: ["ana@casa.example"] });
    expect(received?.headers.get("subject")).toBe("Hola, ñandú");
    expect(received?.headers.get("auto-submitted")).toBe("auto-generated");
    expect(received?.text).toContain("Título");
    expect(received?.html).toContain("<h1");
  });

  it("RF-NUC-92: ni el asunto ni el destinatario pueden añadir cabeceras u otros destinatarios", async () => {
    const transport = createSmtpTransport(envOf());
    await transport.send({ ...mail(), subject: "Hola\r\nBcc: otra@malo.example\r\n\r\ncuerpo" });
    expect(smtp.mails[0]?.headers.has("bcc")).toBe(false);
    expect(smtp.mails[0]?.to).toEqual(["ana@casa.example"]);
    for (const to of ["ana@casa.example\r\nRCPT TO:<otra@malo.example>", "ana@casa.example, otra@malo.example"]) {
      expect(await failureOf(transport.send(mail(to)))).toMatchObject({ code: "RECIPIENT_REJECTED", retryable: false });
    }
    expect(smtp.mails).toHaveLength(1);
  });

  it("RF-NUC-92: exige TLS; si el servidor no cifra, no viajan ni la clave ni el correo", async () => {
    const error = await failureOf(createSmtpTransport(envOf({ tls: "starttls" })).send(mail()));
    expect(error).toMatchObject({ code: "TLS", serviceDown: true });
    expect(smtp.mails).toHaveLength(0);
    expect(smtp.commands.filter((command) => /^(AUTH|MAIL|RCPT|DATA)/i.test(command))).toEqual([]);
  });

  it("RF-NUC-92: no se fía de un certificado que nadie avala", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fogarr-tls-"));
    let server: Server | undefined;
    try {
      const [key, cert] = [path.join(dir, "k.pem"), path.join(dir, "c.pem")];
      execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=localhost", "-days", "1", "-keyout", key, "-out", cert], { stdio: "ignore" });
      let received = "";
      server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (socket) => {
        socket.on("error", () => undefined);
        socket.on("data", (chunk) => (received += chunk.toString()));
        socket.write("220 hola\r\n");
      });
      server.on("tlsClientError", () => undefined);
      await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
      const error = await failureOf(createSmtpTransport(envOf({ tls: "implicit", host: "localhost", port: (server.address() as AddressInfo).port })).send(mail()));
      expect(error.code).toBe("TLS");
      expect(received).toBe("");
    } finally {
      server?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("RF-NUC-92: distingue lo que puede reintentarse de lo que no, sin repetir lo que dijo el servidor", async () => {
    const cases: Array<[prefix: string, reply: string, expected: Partial<MailError>]> = [
      ["AUTH", "535 fogarr no", { code: "AUTH", serviceDown: true }],
      ["RCPT", "550 ana@casa.example no existe", { code: "RECIPIENT_REJECTED", retryable: false, serviceDown: false }],
      ["RCPT", "451 ana@casa.example luego", { code: "RECIPIENT_REJECTED", retryable: true, serviceDown: false }],
      ["RCPT", "554 5.7.1 <ana@casa.example>: Relay access denied", { code: "REJECTED", retryable: true, serviceDown: true }],
      ["MAIL", "550 remitente no", { code: "SENDER_REJECTED", retryable: true, serviceDown: true }],
      ["MESSAGE", "554 no", { code: "REJECTED", retryable: false }],
    ];
    for (const [prefix, reply, expected] of cases) {
      smtp.reply = (command) => (command.startsWith(prefix) ? reply : null);
      const error = await failureOf(createSmtpTransport(envOf()).send(mail()));
      expect(error, reply).toMatchObject(expected);
      expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toMatch(new RegExp(`ana@casa|${PASSWORD}|\\b5\\d\\d `));
      expect(error.cause).toBeUndefined();
    }
  });

  it("RF-NUC-92: si deja de contestar con el mensaje ya entregado, avisa de que puede haber salido", async () => {
    smtp.reply = (command) => (command === "MESSAGE" ? "hang" : null);
    const slow = createSmtpTransport(envOf(), { connectTimeoutMs: 100, timeoutMs: 500 });
    expect(await failureOf(slow.send(mail()))).toMatchObject({ code: "TIMEOUT", uncertain: true });
    smtp.reply = (command) => (command === "CONNECT" ? "hang" : null);
    expect(await failureOf(slow.send(mail()))).toMatchObject({ code: "TIMEOUT", uncertain: false });
  });

  it("RF-NUC-92: un servidor que no contesta no bloquea más que su plazo, ni uno apagado", async () => {
    smtp.reply = (command) => (command === "CONNECT" ? "hang" : null);
    const started = Date.now();
    expect((await failureOf(createSmtpTransport(envOf(), { timeoutMs: 200 }).send(mail()))).code).toBe("TIMEOUT");
    expect(Date.now() - started).toBeLessThan(3_000);
    const { port } = smtp;
    await smtp.close();
    expect((await failureOf(createSmtpTransport(envOf({ port })).send(mail()))).code).toBe("CONNECTION");
  });
});
