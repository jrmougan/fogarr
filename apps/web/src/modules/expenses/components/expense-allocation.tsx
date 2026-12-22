import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { canAllocateTo, useAllocateExpense, useDeallocateExpense, useFindSimilarCosts, useHousehold } from "@fogarr/core/client";
import type { SimilarCost } from "@fogarr/core/contract";
import type { EntityRef } from "@fogarr/core/kernel";
import type { Expense } from "@fogarr/module-expenses/domain/types";
import { errorText } from "@/core/api";
import type { HouseholdView, WebRegistry } from "@/core/household";
import { Button, ConfirmDialog } from "@/ui";
import { AllocationTargets } from "./allocation-targets";
import { OriginValue } from "./origin-value";
import { useMoney } from "./use-money";

/** Lo que se veía al abrir el diálogo: es lo que se envía como `expectedSubject`, aunque el gasto se vuelva a leer. */
type Open = { action: "allocate"; seen: EntityRef | null } | { action: "remove"; seen: EntityRef; title: string };

/**
 * A qué está imputado el gasto, con «Cambiar» y «Quitar», o «Imputar a…» (RF-NUC-174). Los
 * permisos solo ocultan los botones: decide el servidor. Va siempre montado para que un error
 * siga a la vista aunque el gasto, al volver a leerse, ya no ofrezca la acción.
 */
export function ExpenseAllocationRow({ household, registry, expense, canEdit }: { household: HouseholdView; registry: WebRegistry; expense: Expense; canEdit: boolean }) {
  const t = useTranslations();
  const info = useHousehold(household.id).data;
  const allocate = useAllocateExpense();
  const remove = useDeallocateExpense();
  const findSimilar = useFindSimilarCosts(household.id);
  const { money, date: day } = useMoney();
  const [open, setOpen] = useState<Open | null>(null);
  const [checking, setChecking] = useState(false);
  // El destino elegido ya tiene registros que podrían ser este mismo gasto: se pregunta antes.
  const [similar, setSimilar] = useState<{ subject: EntityRef; title: string; items: SimilarCost[] } | null>(null);
  // Cerrar el diálogo mientras se comprueba descarta la respuesta: no se imputa nada después.
  const session = useRef(0);
  const target = { householdId: household.id, expenseId: expense.id };
  const allocation = expense.allocation ?? null;
  const admitting = canEdit ? registry.descriptors.filter((descriptor) => canAllocateTo(info, descriptor)) : [];
  // Sin `entityId`, quien mira no puede ver a qué está imputado: solo se le dice el módulo.
  const current = allocation?.entityType && allocation.entityId ? ({ moduleId: allocation.moduleId, entityType: allocation.entityType, entityId: allocation.entityId } as EntityRef) : null;

  function close(): void {
    session.current += 1;
    setOpen(null);
    setChecking(false);
    setSimilar(null);
    allocate.reset();
    remove.reset();
  }
  const send = (subject: EntityRef) => allocate.mutate({ ...target, subject, expectedSubject: open?.seen ?? null }, { onSuccess: close, onError: () => setSimilar(null) });
  async function choose(subject: EntityRef, title: string): Promise<void> {
    const mine = session.current;
    allocate.reset();
    setChecking(true);
    const items = await findSimilar(subject, expense);
    if (mine !== session.current) return;
    setChecking(false);
    if (items.length > 0) setSimilar({ subject, title, items });
    else send(subject);
  }
  const problem = (error: unknown) =>
    error ? (
      <p role="alert" className="text-danger" data-testid="allocation-error">
        {errorText(error) ?? t("core.server.unreachable")}
      </p>
    ) : null;

  return (
    <>
      {allocation ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span className="text-muted">{t("expenses.allocation.label")}</span>
          <span data-testid="expense-allocation">
            <OriginValue householdId={household.id} origin={allocation} />
          </span>
          {current && admitting.some((descriptor) => descriptor.id === current.moduleId) ? (
            <>
              <Button variant="ghost" onClick={() => setOpen({ action: "allocate", seen: current })} data-testid="expense-allocation-change">
                {t("expenses.allocation.change")}
              </Button>
              <Button variant="ghost" onClick={() => setOpen({ action: "remove", seen: current, title: allocation.title ?? "" })} data-testid="expense-allocation-remove">
                {t("expenses.allocation.remove")}
              </Button>
            </>
          ) : null}
        </div>
      ) : !expense.origin && admitting.length > 0 ? (
        <Button variant="secondary" className="self-start" onClick={() => setOpen({ action: "allocate", seen: null })} data-testid="expense-allocate">
          {t("expenses.allocation.action")}
        </Button>
      ) : null}

      <ConfirmDialog
        open={open?.action === "allocate"}
        title={t(similar ? "expenses.allocation.similarTitle" : "expenses.allocation.title")}
        cancelLabel={t("common.cancel")}
        pending={allocate.isPending}
        onCancel={close}
        {...(similar ? { confirmLabel: t("expenses.allocation.similarContinue"), onConfirm: () => send(similar.subject) } : {})}
      >
        {similar ? (
          <div className="flex flex-col gap-3 text-text" aria-live="polite" data-testid="allocation-similar">
            <p>{t("expenses.allocation.similarBody", { title: similar.title, count: similar.items.length })}</p>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {similar.items.map(({ source, amountCents, currency, date }) => (
                <li key={`${source.ref.entityType}:${source.ref.entityId}`} className="break-words">
                  {t("expenses.allocation.similarItem", { title: source.title, amount: money(amountCents, currency), date: day(date) })}
                </li>
              ))}
            </ul>
            <Button variant="ghost" className="self-start" disabled={allocate.isPending} onClick={() => setSimilar(null)} data-testid="allocation-similar-back">
              {t("expenses.allocation.similarBack")}
            </Button>
          </div>
        ) : (
          <>
            <p>{t("expenses.allocation.hint")}</p>
            {problem(allocate.error)}
            <AllocationTargets householdId={household.id} registry={registry} current={open?.seen ?? null} disabled={checking || allocate.isPending} onChoose={(subject, title) => void choose(subject, title)} />
          </>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={open?.action === "remove"}
        title={t("expenses.allocation.removeTitle")}
        confirmLabel={t("expenses.allocation.remove")}
        cancelLabel={t("common.cancel")}
        pending={remove.isPending}
        onCancel={close}
        onConfirm={() => remove.mutate({ ...target, expectedSubject: open?.seen ?? null }, { onSuccess: close })}
      >
        <p>{t("expenses.allocation.removeBody", { title: open?.action === "remove" ? open.title : "" })}</p>
        {problem(remove.error)}
      </ConfirmDialog>
    </>
  );
}
