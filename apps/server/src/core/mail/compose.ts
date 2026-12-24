// Composición de un correo (docs/spec/01-nucleo.md, RF-NUC-92): texto y HTML con el mismo contenido.
// Funciones puras. El HTML no lleva nada de fuera: ni imágenes, ni fuentes, ni píxeles, ni enlaces
// que cuenten quién los abre. Todo lo que entra se escapa.

export interface MailItem {
  title: string;
  body?: string;
  url?: string;
}

export interface MailContent {
  subject: string;
  title: string;
  paragraphs?: readonly string[];
  /** Lista de avisos, cuando son varios. */
  items?: readonly MailItem[];
  action?: { label: string; url: string };
  /** Por qué llega y cómo dejar de recibirlo. */
  footer?: readonly string[];
  footerLink?: { label: string; url: string };
}

export interface ComposedMail {
  subject: string;
  text: string;
  html: string;
}

const SUBJECT_MAX = 150;

/**
 * Una línea sin caracteres de control ni de dirección de escritura (que harían leer otra cosa). Es
 * también la primera barrera contra la inyección de cabeceras; la segunda es `nodemailer`.
 */
export function oneLine(text: string, max = 300): string {
  const clean = text
    .replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
  const letters = Array.from(clean);
  return letters.length > max ? `${letters.slice(0, max - 1).join("")}…` : clean;
}

/**
 * Nombre elegido por una persona, para un correo que recibe OTRA que aún no la conoce. `null` si lleva
 * algo que no es de un nombre: una dirección, que el programa de correo convertiría en enlace, un
 * teléfono o signos raros. Con el registro abierto, cualquiera elige el suyo.
 */
export function nameForStranger(name: string): string | null {
  const clean = oneLine(name.replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, ""), 60);
  const isPlain = /^[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\uFE0F .,'’&()+ºª-]+$/u.test(clean);
  // Un punto solo abrevia: «Sr. López», «3.º B».
  const hasAddress = clean.replace(/(?<=[\p{L}\p{N}])\.(?=$|[ºª]| [\p{Lu}\p{N}])/gu, "").includes(".");
  return !isPlain || hasAddress || (clean.match(/\p{N}/gu)?.length ?? 0) > 4 ? null : clean;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);

/** Solo enlaces http(s): cualquier otra cosa es un fallo nuestro, no un dato. */
function linkOf(url: string): string {
  const { protocol, href } = new URL(url);
  if (protocol !== "https:" && protocol !== "http:") throw new Error("Enlace de correo no válido");
  return href;
}

export function composeMail(content: MailContent, locale: string): ComposedMail {
  const subject = oneLine(content.subject, SUBJECT_MAX);
  const title = oneLine(content.title);
  const paragraphs = (content.paragraphs ?? []).map((text) => oneLine(text, 1000)).filter(Boolean);
  const items = (content.items ?? []).map((item) => ({ title: oneLine(item.title), body: oneLine(item.body ?? "", 500), url: item.url === undefined ? null : linkOf(item.url) }));
  const action = content.action && { label: oneLine(content.action.label), url: linkOf(content.action.url) };
  const footer = (content.footer ?? []).map((text) => oneLine(text, 500));
  const footerLink = content.footerLink && { label: oneLine(content.footerLink.label), url: linkOf(content.footerLink.url) };

  const text = [
    title,
    ...paragraphs,
    ...items.map((item) => [`- ${item.title}`, item.body && `  ${item.body}`, item.url && `  ${item.url}`].filter(Boolean).join("\n")),
    ...(action ? [`${action.label}:\n${action.url}`] : []),
    ...(footer.length > 0 || footerLink ? [["--", ...footer, ...(footerLink ? [`${footerLink.label}: ${footerLink.url}`] : [])].join("\n")] : []),
  ].join("\n\n");

  const e = escapeHtml;
  const html = [
    `<!doctype html><html lang="${e(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${e(subject)}</title></head>`,
    `<body style="margin:0;padding:24px;font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#1f2933;background:#ffffff"><div style="max-width:560px;margin:0 auto">`,
    `<h1 style="font-size:20px;margin:0 0 16px">${e(title)}</h1>`,
    ...paragraphs.map((paragraph) => `<p style="margin:0 0 16px">${e(paragraph)}</p>`),
    ...(items.length > 0
      ? [
          `<ul style="margin:0 0 16px;padding-left:20px">`,
          ...items.map((item) => `<li style="margin:0 0 12px">${item.url ? `<a href="${e(item.url)}">${e(item.title)}</a>` : `<strong>${e(item.title)}</strong>`}${item.body ? `<br>${e(item.body)}` : ""}</li>`),
          `</ul>`,
        ]
      : []),
    ...(action ? [`<p style="margin:0 0 16px"><a href="${e(action.url)}">${e(action.label)}</a></p>`] : []),
    ...(footer.length > 0 || footerLink
      ? [
          `<p style="margin:24px 0 0;padding-top:12px;border-top:1px solid #d5dbe1;font-size:13px;color:#52606d">`,
          [...footer.map(e), ...(footerLink ? [`<a href="${e(footerLink.url)}">${e(footerLink.label)}</a>`] : [])].join("<br>"),
          `</p>`,
        ]
      : []),
    `</div></body></html>`,
  ].join("\n");
  return { subject, text, html };
}
