import type { Cost } from "@fogarr/core/contract";
import { useTranslations } from "use-intl";

/** Documentos que se irían con el gasto de un coste al borrar su registro. */
export const documentsLostWith = (cost: Cost | null | undefined): number => cost?.link?.documentCount ?? 0;

/**
 * Aviso de que con un gasto se borran sus documentos del archivador (RF-GAS-05 CA7). Solo dice
 * cuántos: quien borra puede no tener permiso para leer sus títulos. `several`: es la suma de los de
 * varios gastos, de los que alguno puede conservarse.
 */
export function ExpenseDocumentsNotice({ count = 0, several = false }: { count?: number | undefined; several?: boolean }) {
  const t = useTranslations();
  if (count === 0) return null;
  return (
    <p role="note" className="rounded-card border border-primary p-3 text-sm" data-testid="expense-documents-warning">
      {t(several ? "core.costs.expensesDocumentsWarning" : "core.costs.expenseDocumentsWarning", { count })}
    </p>
  );
}
