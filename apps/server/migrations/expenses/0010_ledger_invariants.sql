-- Gastos: invariantes contables también en la base de datos
-- (docs/cambios/2026-12-11-invariantes-contables-en-la-base-de-datos.md; docs/spec/02-gastos.md, §4.4).
--
-- Hasta ahora las invariantes 1 y 2 de §4.4 (Σ partes = importe; Σ entradas de un asiento = 0)
-- solo las garantizaba el servicio. Esta migración las respalda en PostgreSQL para que ni un
-- camino futuro ni una edición a mano puedan dejar el libro descuadrado:
--
--  1. Disparadores de restricción `DEFERRABLE INITIALLY DEFERRED`: se comprueban al COMMIT,
--     cuando la transacción ya ha borrado y vuelto a escribir las partes o las entradas.
--     Cada evento hace dos búsquedas por índice («(householdId, expenseId)» y
--     «(householdId, transactionId)», ya existentes); un gasto o un asiento que ya no existe
--     (borrado en la misma transacción, o en cascada al borrar el hogar) no se comprueba.
--     Los gastos se borran de verdad (no hay borrado lógico): sus partes se van en cascada.
--  2. CHECK del origen exacto del asiento: `EXPENSE` ⇔ `expenseId`; `SETTLEMENT` y
--     `SETTLEMENT_VOID` ⇔ `settlementId`.
--  3. La entrada deja de borrarse en cascada con su cuenta: `RESTRICT`.
--  4. CHECK de `resolvedAt` en las liquidaciones resueltas.
--
-- Las comprobaciones de los disparadores NO se aplican a las filas ya guardadas (solo a las
-- que se escriban desde ahora): para revisar un libro existente está `fogarr verify-ledger`.
-- Las funciones solo leen tablas de Gastos y no fijan `search_path`: usan el del servidor.

-- Invariante 1: Σ expenses_split.amountCents de un gasto = expenses_expense.amountCents.
CREATE FUNCTION "expenses_assert_split_sum"("household" TEXT, "expense" TEXT) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    "expected" INTEGER;
    "total" BIGINT;
BEGIN
    SELECT e."amountCents" INTO "expected" FROM "expenses_expense" e WHERE e."householdId" = "household" AND e."id" = "expense";
    -- Gasto borrado en esta transacción: sus partes se han ido con él.
    IF NOT FOUND THEN
        RETURN;
    END IF;
    SELECT COALESCE(SUM(s."amountCents"), 0) INTO "total" FROM "expenses_split" s WHERE s."householdId" = "household" AND s."expenseId" = "expense";
    IF "total" <> "expected" THEN
        RAISE EXCEPTION 'Las partes del gasto % suman % y su importe es %', "expense", "total", "expected"
            USING ERRCODE = 'check_violation', CONSTRAINT = 'expenses_split_sum_check', TABLE = 'expenses_split';
    END IF;
END $$;

CREATE FUNCTION "expenses_split_sum_trigger"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'expenses_expense' THEN
        PERFORM "expenses_assert_split_sum"(NEW."householdId", NEW."id");
        RETURN NULL;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM "expenses_assert_split_sum"(NEW."householdId", NEW."expenseId");
    END IF;
    IF TG_OP = 'DELETE' OR (OLD."householdId", OLD."expenseId") IS DISTINCT FROM (NEW."householdId", NEW."expenseId") THEN
        PERFORM "expenses_assert_split_sum"(OLD."householdId", OLD."expenseId");
    END IF;
    RETURN NULL;
END $$;

-- Un gasto nuevo (o con otro importe) debe tener partes que sumen su importe al COMMIT.
CREATE CONSTRAINT TRIGGER "expenses_expense_split_sum_insert"
    AFTER INSERT ON "expenses_expense"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "expenses_split_sum_trigger"();
CREATE CONSTRAINT TRIGGER "expenses_expense_split_sum_update"
    AFTER UPDATE OF "amountCents" ON "expenses_expense"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW WHEN (OLD."amountCents" IS DISTINCT FROM NEW."amountCents")
    EXECUTE FUNCTION "expenses_split_sum_trigger"();
CREATE CONSTRAINT TRIGGER "expenses_split_sum"
    AFTER INSERT OR DELETE OR UPDATE OF "amountCents", "expenseId", "householdId" ON "expenses_split"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "expenses_split_sum_trigger"();

-- Invariante 2: Σ expenses_ledger_entry.amountCents de un asiento = 0, y ningún asiento sin
-- entradas (invariante 3: si todas serían cero, no hay asiento).
CREATE FUNCTION "expenses_assert_ledger_balanced"("household" TEXT, "transaction" TEXT) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    "entries" BIGINT;
    "total" BIGINT;
BEGIN
    -- Asiento borrado en esta transacción (se vuelve a publicar, o se borró su gasto o su hogar).
    PERFORM 1 FROM "expenses_ledger_transaction" t WHERE t."householdId" = "household" AND t."id" = "transaction";
    IF NOT FOUND THEN
        RETURN;
    END IF;
    SELECT COUNT(*), COALESCE(SUM(e."amountCents"), 0) INTO "entries", "total" FROM "expenses_ledger_entry" e WHERE e."householdId" = "household" AND e."transactionId" = "transaction";
    IF "entries" = 0 THEN
        RAISE EXCEPTION 'El asiento % no tiene entradas', "transaction"
            USING ERRCODE = 'check_violation', CONSTRAINT = 'expenses_ledger_transaction_balanced_check', TABLE = 'expenses_ledger_transaction';
    END IF;
    IF "total" <> 0 THEN
        RAISE EXCEPTION 'Las entradas del asiento % suman % y deben sumar cero', "transaction", "total"
            USING ERRCODE = 'check_violation', CONSTRAINT = 'expenses_ledger_transaction_balanced_check', TABLE = 'expenses_ledger_transaction';
    END IF;
END $$;

CREATE FUNCTION "expenses_ledger_balanced_trigger"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'expenses_ledger_transaction' THEN
        PERFORM "expenses_assert_ledger_balanced"(NEW."householdId", NEW."id");
        RETURN NULL;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM "expenses_assert_ledger_balanced"(NEW."householdId", NEW."transactionId");
    END IF;
    IF TG_OP = 'DELETE' OR (OLD."householdId", OLD."transactionId") IS DISTINCT FROM (NEW."householdId", NEW."transactionId") THEN
        PERFORM "expenses_assert_ledger_balanced"(OLD."householdId", OLD."transactionId");
    END IF;
    RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "expenses_ledger_transaction_balanced"
    AFTER INSERT ON "expenses_ledger_transaction"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "expenses_ledger_balanced_trigger"();
CREATE CONSTRAINT TRIGGER "expenses_ledger_entry_balanced"
    AFTER INSERT OR DELETE OR UPDATE OF "amountCents", "transactionId", "householdId" ON "expenses_ledger_entry"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "expenses_ledger_balanced_trigger"();

-- Origen exacto del asiento: el de un gasto lleva `expenseId` y nada más; el de una
-- liquidación (confirmación o anulación), `settlementId` y nada más. Las dos claves ajenas
-- son CASCADE (nunca SET NULL), así que borrar el origen borra el asiento entero.
ALTER TABLE "expenses_ledger_transaction" ADD CONSTRAINT "expenses_ledger_transaction_expense_origin_check" CHECK (("kind" = 'EXPENSE') = ("expenseId" IS NOT NULL));
ALTER TABLE "expenses_ledger_transaction" ADD CONSTRAINT "expenses_ledger_transaction_settlement_origin_check" CHECK (("kind" IN ('SETTLEMENT', 'SETTLEMENT_VOID')) = ("settlementId" IS NOT NULL));

-- La entrada ya no se borra en cascada con su cuenta: una cuenta con entradas no se borra
-- (borrarla cambiaría saldos en silencio). Al borrar un hogar entero no estorba: la cuenta
-- y sus entradas se van en la misma cascada desde `core_household`.
ALTER TABLE "expenses_ledger_entry" DROP CONSTRAINT "expenses_ledger_entry_accountId_fkey";
ALTER TABLE "expenses_ledger_entry" ADD CONSTRAINT "expenses_ledger_entry_accountId_fkey" FOREIGN KEY ("householdId", "accountId") REFERENCES "expenses_ledger_account" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Una liquidación resuelta (confirmada, rechazada, cancelada o anulada) sabe cuándo se
-- resolvió. `resolvedByMemberId` no se exige: es SET NULL al borrar el miembro.
ALTER TABLE "expenses_settlement" ADD CONSTRAINT "expenses_settlement_resolved_check" CHECK ("status" = 'PENDING' OR "resolvedAt" IS NOT NULL);
