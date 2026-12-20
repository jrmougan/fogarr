-- Segundo factor TOTP y SSO por OIDC (docs/spec/01-nucleo.md, RF-NUC-15 y RF-NUC-16).
--
-- `core_two_factor` tiene la forma que espera el plugin `twoFactor` de Better Auth, más
-- `lastUsedStep` (propia). Tabla global (del usuario, no de un hogar): sin `householdId` y sin
-- política RLS. El SSO no necesita tablas nuevas: su vínculo es una fila de `core_account`
-- (`providerId` = 'oidc') y su `state` vive en `core_verification`.

-- Copia de `core_two_factor.verified`: la lee el plugin en el inicio de sesión.
ALTER TABLE "core_user" ADD COLUMN "twoFactorEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "core_two_factor" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    -- Secreto TOTP CIFRADO (XChaCha20-Poly1305, con la clave derivada de FOGARR_SECRET).
    "secret" TEXT NOT NULL,
    -- JSON con los HMAC-SHA256 de los códigos de recuperación sin usar. Nunca los códigos.
    "backupCodes" TEXT NOT NULL,
    -- false: generado y sin confirmar; no protege nada todavía.
    "verified" BOOLEAN NOT NULL DEFAULT false,
    -- Fallos seguidos del segundo paso y bloqueo temporal de la cuenta (los lleva el plugin).
    "failedVerificationCount" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMPTZ(3),
    -- Último intervalo TOTP de 30 s aceptado: un código de ese intervalo o anterior ya no vale.
    "lastUsedStep" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_two_factor_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "core_two_factor_userId_key" ON "core_two_factor" ("userId");
-- Nadie busca por el secreto; lo declara el esquema del plugin y lo comprueba `auth.int.test.ts`.
CREATE INDEX "core_two_factor_secret_idx" ON "core_two_factor" ("secret");
ALTER TABLE "core_two_factor" ADD CONSTRAINT "core_two_factor_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
