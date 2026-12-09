-- Gastos, primera rebanada (docs/cambios/2026-12-09-gastos-base.md): búsqueda por
-- descripción, etiquetas, perfil de reparto por miembro y libro mayor de partida doble.
-- Especificación: docs/spec/02-gastos.md, apartado 4.2.
--
-- Cada tabla lleva junto a ella sus CHECK, índices, claves foráneas (compuestas
-- `("householdId", <id>)` entre tablas de hogar) y su política RLS, escrita sin exigirla
-- (docs/arquitectura/04-convenciones.md, apartado 5; nunca `ENABLE ROW LEVEL SECURITY`).

-- expenses_expense: descripción normalizada para buscar (RF-GAS-07)
-- Minúsculas, sin diacríticos y con los espacios colapsados (`searchText` del dominio): la
-- escribe el servicio junto a `description`. El filtro de texto es una subcadena sobre esta
-- columna, así que no depende de extensiones de PostgreSQL (`unaccent`, `pg_trgm`).
-- Relleno de las filas anteriores: solo minúsculas (SQL plano no quita acentos); el módulo
-- era un esqueleto sin altas, así que no hay filas que rellenar en ninguna instalación.
ALTER TABLE "expenses_expense" ADD COLUMN "descriptionSearch" TEXT NOT NULL DEFAULT '';
UPDATE "expenses_expense" SET "descriptionSearch" = lower("description");
ALTER TABLE "expenses_expense" ALTER COLUMN "descriptionSearch" DROP DEFAULT;

-- Índice de la clave ajena de las partes hacia su gasto (el único de 0001 empieza por
-- `expenseId` y no por el hogar).
CREATE INDEX "expenses_split_householdId_expenseId_idx" ON "expenses_split" ("householdId", "expenseId");

-- expenses_tag
-- Etiqueta de color del hogar (RF-GAS-47). `nameNormalized` es el nombre sin distinguir
-- mayúsculas (`normalizeTagName` del dominio): único por hogar.
CREATE TABLE "expenses_tag" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "name" VARCHAR(40) NOT NULL,
    "nameNormalized" TEXT NOT NULL,
    -- "#rrggbb".
    "color" TEXT NOT NULL DEFAULT '#8b5cf6',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_tag_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_tag_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_tag_name_check" CHECK (char_length("name") >= 1)
);
CREATE UNIQUE INDEX "expenses_tag_householdId_nameNormalized_key" ON "expenses_tag" ("householdId", "nameNormalized");
ALTER TABLE "expenses_tag" ADD CONSTRAINT "expenses_tag_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "expenses_tag_household_isolation" ON "expenses_tag"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_expense_tag
-- Vínculo gasto–etiqueta. Las dos claves son compuestas: una etiqueta de otro hogar no se
-- puede asociar (RF-GAS-47 CA2). Borrar el gasto o la etiqueta borra el vínculo.
CREATE TABLE "expenses_expense_tag" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_expense_tag_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "expenses_expense_tag_expenseId_tagId_key" ON "expenses_expense_tag" ("expenseId", "tagId");
CREATE INDEX "expenses_expense_tag_householdId_tagId_idx" ON "expenses_expense_tag" ("householdId", "tagId");
CREATE INDEX "expenses_expense_tag_householdId_expenseId_idx" ON "expenses_expense_tag" ("householdId", "expenseId");
ALTER TABLE "expenses_expense_tag" ADD CONSTRAINT "expenses_expense_tag_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_expense_tag" ADD CONSTRAINT "expenses_expense_tag_expenseId_fkey" FOREIGN KEY ("householdId", "expenseId") REFERENCES "expenses_expense" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_expense_tag" ADD CONSTRAINT "expenses_expense_tag_tagId_fkey" FOREIGN KEY ("householdId", "tagId") REFERENCES "expenses_tag" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "expenses_expense_tag_household_isolation" ON "expenses_expense_tag"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_member_profile
-- Perfil de reparto de un miembro (RF-GAS-18). Se crea bajo demanda: sin fila valen los
-- valores por defecto del dominio (incluido si tiene cuenta; peso 1).
-- CHECK: defaultShares entre 1 y 1000.
CREATE TABLE "expenses_member_profile" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "includeInDefaultSplit" BOOLEAN NOT NULL,
    "defaultShares" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_member_profile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_member_profile_shares_check" CHECK ("defaultShares" >= 1 AND "defaultShares" <= 1000)
);
CREATE UNIQUE INDEX "expenses_member_profile_householdId_memberId_key" ON "expenses_member_profile" ("householdId", "memberId");
ALTER TABLE "expenses_member_profile" ADD CONSTRAINT "expenses_member_profile_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_member_profile" ADD CONSTRAINT "expenses_member_profile_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "expenses_member_profile_household_isolation" ON "expenses_member_profile"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- Libro mayor (RF-GAS-34)
CREATE TYPE "expenses_ledger_kind" AS ENUM ('EXPENSE', 'SETTLEMENT', 'SETTLEMENT_VOID');

-- expenses_ledger_account
-- Cuenta de un miembro en el libro del hogar: una por miembro, creada bajo demanda.
-- `memberId` es RESTRICT: quien tiene asientos no se borra (un ex miembro conserva su saldo).
CREATE TABLE "expenses_ledger_account" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_ledger_account_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_ledger_account_householdId_id_key" UNIQUE ("householdId", "id")
);
CREATE UNIQUE INDEX "expenses_ledger_account_householdId_memberId_key" ON "expenses_ledger_account" ("householdId", "memberId");
ALTER TABLE "expenses_ledger_account" ADD CONSTRAINT "expenses_ledger_account_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_ledger_account" ADD CONSTRAINT "expenses_ledger_account_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE POLICY "expenses_ledger_account_household_isolation" ON "expenses_ledger_account"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_ledger_transaction
-- Asiento de suma cero. `dedupeKey` (`expense:<id>`…) es único por hogar: publicar es
-- idempotente. `amountCents` es la magnitud, informativa; `postedDate`, la fecha del gasto.
-- Borrar el gasto borra su asiento. `settlementId` llegará con las liquidaciones.
-- Invariante (servicio + pruebas): Σ entradas = 0.
CREATE TABLE "expenses_ledger_transaction" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "kind" "expenses_ledger_kind" NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "postedDate" DATE NOT NULL,
    "expenseId" TEXT,
    -- Tutores aplicados (v1).
    "attribution" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_ledger_transaction_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_ledger_transaction_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_ledger_transaction_amount_check" CHECK ("amountCents" > 0)
);
CREATE UNIQUE INDEX "expenses_ledger_transaction_householdId_dedupeKey_key" ON "expenses_ledger_transaction" ("householdId", "dedupeKey");
CREATE INDEX "expenses_ledger_transaction_householdId_expenseId_idx" ON "expenses_ledger_transaction" ("householdId", "expenseId");
CREATE INDEX "expenses_ledger_transaction_householdId_postedDate_idx" ON "expenses_ledger_transaction" ("householdId", "postedDate");
ALTER TABLE "expenses_ledger_transaction" ADD CONSTRAINT "expenses_ledger_transaction_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_ledger_transaction" ADD CONSTRAINT "expenses_ledger_transaction_expenseId_fkey" FOREIGN KEY ("householdId", "expenseId") REFERENCES "expenses_expense" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "expenses_ledger_transaction_household_isolation" ON "expenses_ledger_transaction"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_ledger_entry
-- Entrada de un asiento: importe con signo (+ le deben, − debe), nunca cero.
CREATE TABLE "expenses_ledger_entry" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_ledger_entry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_ledger_entry_amount_check" CHECK ("amountCents" <> 0)
);
CREATE UNIQUE INDEX "expenses_ledger_entry_transactionId_accountId_key" ON "expenses_ledger_entry" ("transactionId", "accountId");
CREATE INDEX "expenses_ledger_entry_householdId_accountId_idx" ON "expenses_ledger_entry" ("householdId", "accountId");
CREATE INDEX "expenses_ledger_entry_householdId_transactionId_idx" ON "expenses_ledger_entry" ("householdId", "transactionId");
ALTER TABLE "expenses_ledger_entry" ADD CONSTRAINT "expenses_ledger_entry_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_ledger_entry" ADD CONSTRAINT "expenses_ledger_entry_transactionId_fkey" FOREIGN KEY ("householdId", "transactionId") REFERENCES "expenses_ledger_transaction" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_ledger_entry" ADD CONSTRAINT "expenses_ledger_entry_accountId_fkey" FOREIGN KEY ("householdId", "accountId") REFERENCES "expenses_ledger_account" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "expenses_ledger_entry_household_isolation" ON "expenses_ledger_entry"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
