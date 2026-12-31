-- Gastos: datos del comercio y del ticket (RF-GAS-01 CA8 y CA9). Especificación: docs/spec/02-gastos.md;
-- propuesta: docs/cambios/2026-12-26-gastos-datos-del-comercio.md.

-- expenses_expense: datos de la compra
-- Todos opcionales. Los limpia y valida `domain/purchase.ts`; los CHECK repiten sus longitudes.
-- `purchaseTime` es la hora local impresa, `HH:MM`, sin zona. `purchaseSearch` es derivada (comercio,
-- dirección y número, sin mayúsculas ni acentos), para el filtro de texto (RF-GAS-07).
ALTER TABLE "expenses_expense"
    ADD COLUMN "merchantName" TEXT,
    ADD COLUMN "merchantAddress" TEXT,
    ADD COLUMN "merchantTaxId" TEXT,
    ADD COLUMN "receiptNumber" TEXT,
    ADD COLUMN "purchaseTime" TEXT,
    ADD COLUMN "purchaseSearch" TEXT,
    ADD CONSTRAINT "expenses_expense_merchantName_check" CHECK (char_length("merchantName") BETWEEN 1 AND 120),
    ADD CONSTRAINT "expenses_expense_merchantAddress_check" CHECK (char_length("merchantAddress") BETWEEN 1 AND 200),
    ADD CONSTRAINT "expenses_expense_merchantTaxId_check" CHECK (char_length("merchantTaxId") BETWEEN 1 AND 32),
    ADD CONSTRAINT "expenses_expense_receiptNumber_check" CHECK (char_length("receiptNumber") BETWEEN 1 AND 64),
    ADD CONSTRAINT "expenses_expense_purchaseTime_check" CHECK ("purchaseTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
