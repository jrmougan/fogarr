-- Gastos: tutores económicos (RF-GAS-19), de dónde sale un pago (RF-GAS-42) y rastro de lo que
-- se pasó a un hogar compartido (RF-GAS-08 CA4). Especificación: docs/spec/02-gastos.md;
-- propuesta: docs/cambios/2026-12-20-gastos-dinero-entre-personas.md.
--
-- Cada tabla lleva junto a ella sus CHECK, índices, claves foráneas (compuestas
-- `("householdId", <id>)`) y su política RLS, escrita sin exigirla
-- (docs/arquitectura/04-convenciones.md, apartado 5; nunca `ENABLE ROW LEVEL SECURITY`).

-- expenses_member_guardian
-- Quién responde de la parte de un miembro sin cuenta, a partes iguales. Solo vale para los gastos
-- nuevos: lo que se cargó en cada gasto queda en `expenses_split_charge`. Una fila deja de contar
-- (sin borrarse) si el tutor sale del hogar o si el miembro pasa a tener cuenta: lo decide el servicio.
-- CHECK: nadie es tutor de sí mismo.
CREATE TABLE "expenses_member_guardian" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "dependentMemberId" TEXT NOT NULL,
    "guardianMemberId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_member_guardian_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_member_guardian_distinct_check" CHECK ("dependentMemberId" <> "guardianMemberId")
);
CREATE UNIQUE INDEX "expenses_member_guardian_dependent_guardian_key" ON "expenses_member_guardian" ("householdId", "dependentMemberId", "guardianMemberId");
CREATE INDEX "expenses_member_guardian_householdId_guardianMemberId_idx" ON "expenses_member_guardian" ("householdId", "guardianMemberId");
ALTER TABLE "expenses_member_guardian" ADD CONSTRAINT "expenses_member_guardian_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_member_guardian" ADD CONSTRAINT "expenses_member_guardian_dependentMemberId_fkey" FOREIGN KEY ("householdId", "dependentMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses_member_guardian" ADD CONSTRAINT "expenses_member_guardian_guardianMemberId_fkey" FOREIGN KEY ("householdId", "guardianMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE POLICY "expenses_member_guardian_household_isolation" ON "expenses_member_guardian"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_split_charge
-- A quién se cargó la parte de un miembro con tutores en UN gasto: una fila por tutor. Es la
-- atribución que usó su asiento (RF-GAS-19 CA3): editar el gasto la reutiliza y cambiar los tutores
-- no la toca. Vive aquí y no en `expenses_ledger_transaction.attribution` (que queda sin uso) porque un
-- gasto cuyas entradas se anulan no tiene asiento. Sin filas, cada uno responde de su parte.
-- Invariante (servicio, `verify-ledger` y pruebas): Σ de un miembro en un gasto = su parte.
-- CHECK: importe >= 0 (con una parte de un céntimo y dos tutores, a uno le toca 0); miembros distintos.
CREATE TABLE "expenses_split_charge" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "dependentMemberId" TEXT NOT NULL,
    "guardianMemberId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_split_charge_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_split_charge_amount_check" CHECK ("amountCents" >= 0),
    CONSTRAINT "expenses_split_charge_distinct_check" CHECK ("dependentMemberId" <> "guardianMemberId")
);
CREATE UNIQUE INDEX "expenses_split_charge_expense_dependent_guardian_key" ON "expenses_split_charge" ("householdId", "expenseId", "dependentMemberId", "guardianMemberId");
CREATE INDEX "expenses_split_charge_householdId_guardianMemberId_idx" ON "expenses_split_charge" ("householdId", "guardianMemberId");
CREATE INDEX "expenses_split_charge_householdId_dependentMemberId_idx" ON "expenses_split_charge" ("householdId", "dependentMemberId");
ALTER TABLE "expenses_split_charge" ADD CONSTRAINT "expenses_split_charge_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_split_charge" ADD CONSTRAINT "expenses_split_charge_expenseId_fkey" FOREIGN KEY ("householdId", "expenseId") REFERENCES "expenses_expense" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_split_charge" ADD CONSTRAINT "expenses_split_charge_dependentMemberId_fkey" FOREIGN KEY ("householdId", "dependentMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses_split_charge" ADD CONSTRAINT "expenses_split_charge_guardianMemberId_fkey" FOREIGN KEY ("householdId", "guardianMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE POLICY "expenses_split_charge_household_isolation" ON "expenses_split_charge"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_guardian_transfer
-- Deuda que un miembro YA tenía y que asume un tutor (RF-GAS-19 CA4): queda escrita en el libro para que
-- pagarla la salde de verdad, y cambiar después los tutores no la vuelva a reclamar. Positivo: el tutor la
-- asume. Negativo: se le devuelve, porque se corrigió o borró un gasto de los que la formaban. No se edita ni
-- se borra. `debtId` agrupa los traspasos de una misma deuda (`opens`: los que la abrieron, que dan la
-- proporción entre tutores). `supportId` es el gasto, o el pago cobrado, del que sale, y `supportCents`, lo que
-- aportaba al saldo del miembro al asumirla; `triggerId` y `triggerCents`, lo mismo del gasto suyo que al cambiar
-- la dejó sin cubrir, si fue por eso. Con ellos se decide cuánto queda de ella hoy (`transfersForChange`). Sin
-- claves foráneas: pueden no existir ya. `seq` da el orden en que se escribieron. CHECK: del gasto que la
-- sostiene, un coste; del que la destapó, un saldo a favor o cero.
CREATE TABLE "expenses_guardian_transfer" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "dependentMemberId" TEXT NOT NULL,
    "guardianMemberId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    -- Fecha civil del hogar.
    "date" DATE NOT NULL,
    "debtId" TEXT NOT NULL,
    "opens" BOOLEAN NOT NULL,
    "supportId" TEXT NOT NULL,
    "supportCents" INTEGER NOT NULL,
    "triggerId" TEXT,
    "triggerCents" INTEGER NOT NULL,
    "seq" INTEGER GENERATED ALWAYS AS IDENTITY,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_guardian_transfer_support_check" CHECK ("supportCents" < 0),
    CONSTRAINT "expenses_guardian_transfer_trigger_check" CHECK ("triggerCents" >= 0 AND ("triggerId" IS NOT NULL OR "triggerCents" = 0)),
    CONSTRAINT "expenses_guardian_transfer_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_guardian_transfer_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_guardian_transfer_amount_check" CHECK ("amountCents" <> 0),
    CONSTRAINT "expenses_guardian_transfer_distinct_check" CHECK ("dependentMemberId" <> "guardianMemberId")
);
CREATE INDEX "expenses_guardian_transfer_householdId_dependentMemberId_idx" ON "expenses_guardian_transfer" ("householdId", "dependentMemberId");
CREATE INDEX "expenses_guardian_transfer_householdId_guardianMemberId_idx" ON "expenses_guardian_transfer" ("householdId", "guardianMemberId");
ALTER TABLE "expenses_guardian_transfer" ADD CONSTRAINT "expenses_guardian_transfer_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_guardian_transfer" ADD CONSTRAINT "expenses_guardian_transfer_dependentMemberId_fkey" FOREIGN KEY ("householdId", "dependentMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses_guardian_transfer" ADD CONSTRAINT "expenses_guardian_transfer_guardianMemberId_fkey" FOREIGN KEY ("householdId", "guardianMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE POLICY "expenses_guardian_transfer_household_isolation" ON "expenses_guardian_transfer"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- Su asiento, `guardian-transfer:<id>`. El valor nuevo no se usa en esta migración (PostgreSQL no lo permite
-- en la transacción que lo crea): el origen se exige por las columnas. Todo asiento tiene exactamente uno.
ALTER TYPE "expenses_ledger_kind" ADD VALUE 'GUARDIAN_TRANSFER';
ALTER TABLE "expenses_ledger_transaction" ADD COLUMN "guardianTransferId" TEXT;
ALTER TABLE "expenses_ledger_transaction" ADD CONSTRAINT "expenses_ledger_transaction_one_origin_check" CHECK (num_nonnulls("expenseId", "settlementId", "guardianTransferId") = 1);
CREATE INDEX "expenses_ledger_transaction_householdId_guardianTransferId_idx" ON "expenses_ledger_transaction" ("householdId", "guardianTransferId");
ALTER TABLE "expenses_ledger_transaction" ADD CONSTRAINT "expenses_ledger_transaction_guardianTransferId_fkey" FOREIGN KEY ("householdId", "guardianTransferId") REFERENCES "expenses_guardian_transfer" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- expenses_shared_expense
-- Gasto que estuvo en este hogar (el personal) y se pasó a uno compartido: con él, repetir la
-- operación responde 409 `EXPENSE_ALREADY_SHARED` y dice dónde está. Vale también para los gastos que no
-- vienen de un CSV, que no dejan lápida. Los identificadores del destino no llevan clave foránea: son
-- de otro hogar.
CREATE TABLE "expenses_shared_expense" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- Identificador que tenía el gasto en este hogar.
    "expenseId" TEXT NOT NULL,
    "targetHouseholdId" TEXT NOT NULL,
    "targetExpenseId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_shared_expense_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "expenses_shared_expense_householdId_expenseId_key" ON "expenses_shared_expense" ("householdId", "expenseId");
ALTER TABLE "expenses_shared_expense" ADD CONSTRAINT "expenses_shared_expense_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "expenses_shared_expense_household_isolation" ON "expenses_shared_expense"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_settlement: por qué existe el pago
-- `DECLARED`: lo registró una persona. `CLOSING`: lo propuso fogarr al pasar el hogar a «Saldando
-- cuentas» (RF-GAS-42). Todos los existentes los registró una persona.
ALTER TABLE "expenses_settlement" ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'DECLARED';
ALTER TABLE "expenses_settlement" ADD CONSTRAINT "expenses_settlement_origin_check" CHECK ("origin" IN ('DECLARED', 'CLOSING'));
