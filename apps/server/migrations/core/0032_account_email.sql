-- Verificar y cambiar el correo de la cuenta (docs/spec/01-nucleo.md, RF-NUC-176 y RF-NUC-177;
-- docs/cambios/2026-12-25-flecos-del-correo.md).
--
-- Una fila es un correo pendiente de enviar o un enlace que espera a que lo abran. La dirección vive
-- aquí y en ningún otro sitio: ni en la cola ni en el registro.
CREATE TABLE "core_account_email" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    -- VERIFY y CHANGE llevan enlace; los NOTICE_* avisan a la dirección anterior.
    "kind" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    -- sha256 del token, que se crea al enviar: NULL mientras no ha salido.
    "tokenHash" TEXT,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    -- Cuándo toca enviarlo, reintentarlo o dar por perdido a quien lo reservó. NULL: no queda nada que enviar.
    "nextAttemptAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_account_email_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_account_email_kind_check" CHECK ("kind" IN ('VERIFY', 'CHANGE', 'NOTICE_REQUESTED', 'NOTICE_CHANGED')),
    CONSTRAINT "core_account_email_token_check" CHECK ("tokenHash" IS NULL OR "kind" IN ('VERIFY', 'CHANGE')),
    CONSTRAINT "core_account_email_attempts_check" CHECK ("attempts" >= 0),
    CONSTRAINT "core_account_email_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "core_account_email_tokenHash_key" ON "core_account_email" ("tokenHash") WHERE "tokenHash" IS NOT NULL;
-- De dos peticiones seguidas solo vale la última: una fila de cada clase por cuenta.
CREATE UNIQUE INDEX "core_account_email_link_key" ON "core_account_email" ("userId", "kind") WHERE "kind" IN ('VERIFY', 'CHANGE');
CREATE INDEX "core_account_email_userId_idx" ON "core_account_email" ("userId");
CREATE INDEX "core_account_email_pending_idx" ON "core_account_email" ("nextAttemptAt") WHERE "nextAttemptAt" IS NOT NULL;
