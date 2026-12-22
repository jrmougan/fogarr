import { useState } from "react";
import { useTranslations } from "use-intl";
import { canAllocateTo, useAllocateExpense, useDeallocateExpense, useHousehold } from "@fogarr/core/client";
import type { EntityRef } from "@fogarr/core/kernel";
import type { Expense } from "@fogarr/module-expenses/domain/types";
import { errorText } from "@/core/api";
import type { HouseholdView, WebRegistry } from "@/core/household";
import { Button, ConfirmDialog } from "@/ui";
import { AllocationTargets } from "./allocation-targets";
import { OriginValue } from "./origin-value";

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
  const [open, setOpen] = useState<Open | null>(null);
  const target = { householdId: household.id, expenseId: expense.id };
  const allocation = expense.allocation ?? null;
  const admitting = canEdit ? registry.descriptors.filter((descriptor) => canAllocateTo(info, descriptor)) : [];
  // Sin `entityId`, quien mira no puede ver a qué está imputado: solo se le dice el módulo.
  const current = allocation?.entityType && allocation.entityId ? ({ moduleId: allocation.moduleId, entityType: allocation.entityType, entityId: allocation.entityId } as EntityRef) : null;

  function close(): void {
    setOpen(null);
    allocate.reset();
    remove.reset();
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

      <ConfirmDialog open={open?.action === "allocate"} title={t("expenses.allocation.title")} cancelLabel={t("common.cancel")} pending={allocate.isPending} onCancel={close}>
        <p>{t("expenses.allocation.hint")}</p>
        {problem(allocate.error)}
        <AllocationTargets
          householdId={household.id}
          registry={registry}
          current={open?.seen ?? null}
          disabled={allocate.isPending}
          onChoose={(subject) => allocate.mutate({ ...target, subject, expectedSubject: open?.seen ?? null }, { onSuccess: close })}
        />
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
