-- Claves de API personales (docs/spec/01-nucleo.md, RF-NUC-140).
--
-- Una clave es del USUARIO y actúa con sus permisos; opcionalmente está limitada a un hogar
-- (`scopeHouseholdId`). De la clave solo se guarda su sha256 (`keyHash`) y, para reconocerla
-- en la lista, `prefix` (`fgr_` y sus cuatro primeros caracteres). Nunca la clave.
--
-- Tabla global (del usuario, no de un hogar), igual que `core_device`: sin `householdId` y
-- sin política RLS. La columna del hogar se llama `scopeHouseholdId` precisamente porque
-- NO convierte la fila en un dato del hogar: es un límite de la credencial.
CREATE TABLE "core_api_key" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    -- sha256 de la clave.
    "keyHash" TEXT NOT NULL,
    -- NULL: vale para todos los hogares del usuario.
    "scopeHouseholdId" TEXT,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "lastUsedAt" TIMESTAMPTZ(3),
    "lastIp" TEXT,
    "revokedAt" TIMESTAMPTZ(3),
    -- USER | PASSWORD_CHANGED | PASSWORD_RESET | MEMBER_LEFT
    "revokedReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_api_key_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_api_key_revoked_check" CHECK (("revokedAt" IS NULL) = ("revokedReason" IS NULL))
);
CREATE UNIQUE INDEX "core_api_key_keyHash_key" ON "core_api_key" ("keyHash");
CREATE INDEX "core_api_key_userId_revokedAt_idx" ON "core_api_key" ("userId", "revokedAt");
CREATE INDEX "core_api_key_scopeHouseholdId_idx" ON "core_api_key" ("scopeHouseholdId") WHERE "scopeHouseholdId" IS NOT NULL;
CREATE INDEX "core_api_key_expiresAt_idx" ON "core_api_key" ("expiresAt");
ALTER TABLE "core_api_key" ADD CONSTRAINT "core_api_key_userId_fkey" FOREIGN KEY ("userId") REFERENCES "core_user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_api_key" ADD CONSTRAINT "core_api_key_scopeHouseholdId_fkey" FOREIGN KEY ("scopeHouseholdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
