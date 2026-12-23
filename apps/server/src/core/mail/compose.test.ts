import { describe, expect, it } from "vitest";
import { composeMail, nameForStranger, oneLine } from "./compose";

describe("composeMail", () => {
  const evil = `Casa\r\nBcc: otra@ejemplo.org\u2028<img src="https://malo.example/x.png" onerror='x'>&\u202E`;
  const mail = composeMail(
    {
      subject: evil,
      title: evil,
      paragraphs: [evil],
      items: [{ title: evil, body: evil, url: "https://casa.example/h/1?a=1&b=2" }],
      action: { label: evil, url: "https://casa.example/x" },
      footer: [evil],
      footerLink: { label: "Elegir", url: "https://casa.example/account/notifications" },
    },
    "es",
  );

  it("RF-NUC-92: el asunto es una sola línea, sin caracteres de control", () => {
    expect(mail.subject).not.toMatch(/[\p{Cc}\u2028\u202E]/u);
    expect(mail.subject.startsWith("Casa Bcc: otra@ejemplo.org")).toBe(true);
    expect(Array.from(composeMail({ subject: "ñ".repeat(500), title: "x" }, "es").subject)).toHaveLength(150);
  });

  it("RF-NUC-92: el HTML va escapado y no pide nada de fuera", () => {
    expect(mail.html).not.toMatch(/<(img|script|link|iframe|style|object|svg)\b/i);
    expect(mail.html).not.toMatch(/\b(src|background|srcset)=["']/i);
    expect(mail.html).not.toMatch(/url\(|@import/i);
    expect(mail.html).toContain("&lt;img src=&quot;https://malo.example/x.png&quot; onerror=&#39;x&#39;&gt;&amp;");
    expect(mail.html).toContain('href="https://casa.example/h/1?a=1&amp;b=2"');
  });

  it("RF-NUC-92: el texto lleva lo mismo que el HTML, enlaces incluidos", () => {
    for (const url of ["https://casa.example/h/1?a=1&b=2", "https://casa.example/x", "https://casa.example/account/notifications"]) expect(mail.text).toContain(url);
  });

  it("RF-NUC-92: solo admite enlaces http y https", () => {
    expect(() => composeMail({ subject: "a", title: "a", action: { label: "a", url: "javascript:alert(1)" } }, "es")).toThrow();
  });
});

describe("nameForStranger", () => {
  it("RF-NUC-49: un nombre que parece una dirección no viaja a quien aún no conoce el hogar", () => {
    for (const name of ["Premio en malo.example", "https://x", "yo@x", "  ", "ganador.es/entra", "1.2.3.4/pago", "evil .com", "evil. com", "evil。com", "evil\u200B.com", "EVIL.COM", "LLAMA YA al 900 123 456", "Premio!"]) expect(nameForStranger(name)).toBeNull();
    for (const name of ["Casa de Ana", "Piso 3.º B", "Sr. López", "C. Mayor 42", "Los López-Vázquez", "Casa 🏠", "Ana (Coruña)"]) expect(nameForStranger(name)).toBe(name);
  });

  it("RF-NUC-49: y se queda en una línea", () => {
    expect(nameForStranger("Ana\r\nBcc x")).toBe("Ana Bcc x");
    expect(oneLine("a\tb  c")).toBe("a b c");
  });
});
