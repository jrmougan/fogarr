// Canal `EMAIL` de las notificaciones (docs/spec/01-nucleo.md, RF-NUC-92).
export { deliverPendingEmail, EMAIL_MAX_ATTEMPTS, emailJobs, emailRetryDelayMs, type DeliverEmailResult } from "./delivery";
export { EMAIL_DELIVER_JOB } from "./state";
