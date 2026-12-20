-- Instantánea completa de Listas para la réplica (RF-NUC-161, RF-LIS-17): los elementos del
-- hogar se recorren por páginas en el orden de su `id`. Sin este índice cada página ordenaría
-- todos los elementos del hogar.
CREATE UNIQUE INDEX "lists_item_householdId_id_key" ON "lists_item" ("householdId", "id");
