// API pública de `@/core/mail`: correo opcional por SMTP (docs/spec/01-nucleo.md, RF-NUC-92). Es el
// ÚNICO sitio que usa `nodemailer`; los módulos avisan con `notify` y no envían correos.
export { composeMail, escapeHtml, nameForStranger, oneLine, type ComposedMail, type MailContent, type MailItem } from "./compose";
export { MailError, mailErrorOf } from "./errors";
export { configureMail, isMailActive, mailSettings, mailTranslator, readMailState, sendMail, webUrl, type MailSettings, type MailState, type SendMailInput } from "./mail";
export { createSmtpTransport, SEND_TIMEOUT_MS, type MailTransport, type OutgoingMail } from "./transport";
