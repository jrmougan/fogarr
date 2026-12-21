import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useListProposals } from "@fogarr/core/client";
import type { ListProposalTarget } from "@fogarr/core/contract";
import { useAddSuppliesToList } from "@fogarr/module-maintenance/client/use-tasks";
import type { AddSuppliesInput, Task } from "@fogarr/module-maintenance/domain/types";
import { mayDo, ErrorNote, linkClass } from "./shared";
import type { HouseholdView } from "@/core/household";
import { Button, CheckboxField, ConfirmDialog, Icon, SelectField, TextField } from "@/ui";

interface SupplyLine {
  /** El texto original: clave estable de la fila. */
  source: string;
  checked: boolean;
  text: string;
  quantity: string;
}

/** Lo que se envía: solo los marcados y con texto; la cantidad, solo si se escribe (RF-MAN-59 d). */
export function suppliesToSend(lines: readonly SupplyLine[], listId: string | null): AddSuppliesInput["items"] {
  return lines
    .filter((line) => line.checked && line.text.trim() !== "")
    .map((line) => ({ text: line.text.trim(), ...(line.quantity.trim() ? { quantity: line.quantity.trim() } : {}), ...(listId ? { listId } : {}) }));
}

function SuppliesDialog({
  household,
  task,
  targets,
  onDone,
  onCancel,
}: {
  household: HouseholdView;
  task: Task;
  targets: readonly ListProposalTarget[];
  onDone(added: { count: number; list: ListProposalTarget }): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const add = useAddSuppliesToList();
  const [lines, setLines] = useState<SupplyLine[]>(() => task.supplies.map((text) => ({ source: text, checked: true, text, quantity: "" })));
  const [listId, setListId] = useState(() => (targets.find((target) => target.isDefault) ?? targets[0])?.listId ?? null);
  const list = targets.find((target) => target.listId === listId);
  const items = suppliesToSend(lines, listId);
  const patch = (index: number, change: Partial<SupplyLine>) => setLines((current) => current.map((line, position) => (position === index ? { ...line, ...change } : line)));
  // Un elemento marcado sin texto se perdería sin decirlo.
  const blank = lines.some((line) => line.checked && line.text.trim() === "");

  return (
    <ConfirmDialog
      open
      title={t("maintenance.supplies.dialogTitle")}
      confirmLabel={t("maintenance.supplies.confirm")}
      cancelLabel={t("common.cancel")}
      pending={add.isPending}
      confirmDisabled={!list || items.length === 0 || blank}
      onCancel={onCancel}
      onConfirm={() => {
        if (list) add.mutate({ householdId: household.id, taskId: task.id, items }, { onSuccess: (result) => onDone({ count: result.items.length, list }) });
      }}
    >
      <div className="flex flex-col gap-3 text-text" data-testid="supplies-dialog">
        {lines.map((line, index) => (
          <div key={`${index}-${line.source}`} className="flex flex-col gap-2">
            <CheckboxField label={line.source} checked={line.checked} onChange={(event) => patch(index, { checked: event.target.checked })} />
            {line.checked ? (
              <div className="grid grid-cols-[2fr_1fr] gap-2 pl-7">
                <TextField label={t("maintenance.supplies.text")} aria-label={t("maintenance.supplies.textOf", { name: line.source })} value={line.text} maxLength={120} onChange={(event) => patch(index, { text: event.target.value })} />
                <TextField
                  label={t("maintenance.supplies.quantity")}
                  aria-label={t("maintenance.supplies.quantityOf", { name: line.source })}
                  value={line.quantity}
                  maxLength={40}
                  onChange={(event) => patch(index, { quantity: event.target.value })}
                />
              </div>
            ) : null}
          </div>
        ))}
        {targets.length > 0 ? (
          <SelectField label={t("maintenance.supplies.target")} value={listId ?? ""} options={targets.map((target) => ({ value: target.listId, label: target.name }))} onChange={(event) => setListId(event.target.value)} />
        ) : (
          <p className="text-sm">{t("maintenance.supplies.noTargets")}</p>
        )}
        <ErrorNote error={add.error} />
      </div>
    </ConfirmDialog>
  );
}

/**
 * «Añadir a la lista» (RF-MAN-59): abre la confirmación con los consumibles. Sin consumibles, sin
 * Listas activo o sin poder escribir en ella, el botón no aparece.
 */
export function AddSuppliesButton({ household, task }: { household: HouseholdView; task: Task }) {
  const t = useTranslations();
  const offered = task.supplies.length > 0 && household.modules.includes("lists") && mayDo(household, "maintenance.task.complete");
  // Las propuestas del núcleo dicen a qué listas puede añadir este miembro.
  const proposals = useListProposals(household.id, { enabled: offered });
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<{ count: number; list: ListProposalTarget } | null>(null);
  if (!offered || !proposals.data?.canDecide) return null;
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="secondary"
        className="self-start"
        onClick={() => {
          setAdded(null);
          setOpen(true);
        }}
        data-testid="task-supplies-add"
      >
        <Icon name="ShoppingCart" />
        {t("maintenance.supplies.add")}
      </Button>
      <output className="text-sm">
        {added ? (
          <>
            {t("maintenance.supplies.added", { count: added.count })}{" "}
            <Link to="/h/$householdId/lists/$listId" params={{ householdId: household.id, listId: added.list.listId }} className={linkClass}>
              {added.list.name}
            </Link>
          </>
        ) : null}
      </output>
      {open ? (
        <SuppliesDialog
          household={household}
          task={task}
          targets={proposals.data.targets}
          onCancel={() => setOpen(false)}
          onDone={(result) => {
            setAdded(result);
            setOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}
