import { useState } from "react";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { useExpensesSettings } from "@fogarr/module-expenses/client/use-settings";
import { isSettlementConflict, useSettlementActions } from "@fogarr/module-expenses/client/use-settlements";
import { formatAmountInput, parseAmount } from "@fogarr/module-expenses/domain/split-draft";
import { MAX_AMOUNT_CENTS } from "@fogarr/module-expenses/domain/splits";
import type { Settlement } from "@fogarr/module-expenses/domain/types";
import { failureText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, ConfirmDialog, SelectField, TextField } from "@/ui";
import { useMoney } from "./use-money";

export interface SettlementPerson {
  memberId: string;
  displayName: string;
  /** `FORMER`: ya no está en el hogar, pero conserva saldo. */
  status: string;
}

export interface SettlementDraft {
  /** `pay`: pago yo. `received`: me han pagado. `edit`: cambiar una pendiente. */
  mode: "pay" | "received" | "edit";
  fromMemberId?: string;
  toMemberId?: string;
  amountCents?: number;
  /** En `edit`, la liquidación que se cambia. */
  settlement?: Settlement;
  /** Gasto que se paga (RF-GAS-79): las dos personas quedan fijas. */
  expense?: { id: string; description: string };
}

/**
 * Diálogo para declarar un pago (RF-GAS-37, RF-GAS-41) o cambiar uno pendiente (RF-GAS-39).
 * Propone el importe del plan, pero se puede pagar de más o de menos. Quien no gestiona
 * liquidaciones solo declara pagos en los que es una de las dos partes; el servidor decide
 * si el pago nace pendiente o confirmado. Si la API falla, el error se queda a la vista y
 * el diálogo no se cierra (RF-GAS-37 CA4).
 *
 * Reintentos sin duplicar (RF-GAS-37 CA6): el `id` del pago se genera al abrir el diálogo y
 * es el mismo en cada «Registrar pago», así que un reintento tras perder la respuesta
 * devuelve el pago ya registrado. Al cambiar uno pendiente se envía la versión que se abrió
 * (RF-GAS-39 CA4): si otro lo cambió entretanto, el servidor responde 409
 * `SETTLEMENT_CONFLICT` y «Volver a cargar» rehace el formulario con los datos al día.
 */
export function SettlementDialog(props: SettlementDialogProps) {
  // Cada «Volver a cargar» monta el formulario de nuevo con la liquidación recién leída.
  const [generation, setGeneration] = useState(0);
  return <SettlementDialogBody key={generation} {...props} onReload={() => setGeneration((value) => value + 1)} />;
}

interface SettlementDialogProps {
  household: HouseholdView;
  people: readonly SettlementPerson[];
  currency: string;
  draft: SettlementDraft;
  /** Lo que debe en total cada uno: por encima se avisa de que el saldo cambia de lado. Al cambiar un pago no se usa. */
  debts?: ReadonlyMap<string, number>;
  onClose(): void;
}

function SettlementDialogBody({ household, people, currency, draft, debts, onClose, onReload }: SettlementDialogProps & { onReload(): void }) {
  const t = useTranslations();
  const { decimal, money } = useMoney();
  const info = useHousehold(household.id);
  const settings = useExpensesSettings(household.id);
  const actions = useSettlementActions();
  const editing = draft.mode === "edit" ? draft.settlement : undefined;
  const mutation = editing ? actions.update : actions.create;
  const me = household.member.id;
  const manages = can(household, "expenses.settlement.manage");
  // Fijados al abrir: el `id` del alta (igual en cada reintento) y la versión que se edita.
  const [clientId] = useState(createId);
  const [loadedVersion] = useState(editing?.updatedAt);

  const [from, setFrom] = useState(editing?.fromMemberId ?? draft.fromMemberId ?? (draft.mode === "pay" ? me : ""));
  const [to, setTo] = useState(editing?.toMemberId ?? draft.toMemberId ?? (draft.mode === "received" ? me : ""));
  const initialAmount = editing?.amountCents ?? draft.amountCents;
  const [amountText, setAmountText] = useState(initialAmount ? formatAmountInput(initialAmount, decimal) : "");
  const [date, setDate] = useState(editing?.date ?? "");
  const [method, setMethod] = useState<string>(editing?.method ?? "");
  const [note, setNote] = useState(editing?.note ?? "");

  // «Hoy» en la zona del hogar, fijado al abrir el diálogo.
  const [openedAt] = useState(() => new Date());
  const today = info.data ? todayIn(info.data.timezone, openedAt) : "";
  const enabled = settings.data?.settlementMethods ?? [];
  // Al editar, el método que ya tenía sigue en la lista aunque el hogar lo haya desactivado.
  const methods = editing && !enabled.includes(editing.method) ? [editing.method, ...enabled] : enabled;
  const chosenMethod = method || (methods.includes("CASH") ? "CASH" : (methods[0] ?? ""));
  const chosenDate = date || today;

  const parsed = amountText.trim() === "" ? null : parseAmount(amountText);
  const amountCents = parsed !== null && parsed > 0 && parsed <= MAX_AMOUNT_CENTS ? parsed : null;
  const samePerson = from !== "" && from === to;
  const ready = from !== "" && to !== "" && !samePerson && amountCents !== null && chosenMethod !== "" && chosenDate !== "";

  const debtCents = editing ? undefined : debts?.get(from);
  const debtParams = { name: people.find((person) => person.memberId === from)?.displayName ?? "—", debt: money(debtCents ?? 0, currency) };

  const option = (person: SettlementPerson) => ({
    value: person.memberId,
    label: person.status === "FORMER" ? t("expenses.form.formerMember", { name: person.displayName }) : person.displayName,
  });
  const choose = { value: "", label: t("expenses.settlements.choose") };
  // Sin gestionar liquidaciones, mi lado del pago es fijo: pago yo, o me pagan a mí.
  const fromLocked = Boolean(editing ?? draft.expense) || (!manages && draft.mode === "pay");
  const toLocked = Boolean(editing ?? draft.expense) || (!manages && draft.mode === "received");

  function submit(): void {
    if (!ready || amountCents === null) return;
    const common = { householdId: household.id, amountCents, date: chosenDate, method: chosenMethod, note: note.trim() || null };
    if (editing) actions.update.mutate({ ...common, settlementId: editing.id, ...(loadedVersion ? { expectedUpdatedAt: loadedVersion } : {}) }, { onSuccess: onClose });
    else actions.create.mutate({ ...common, id: clientId, fromMemberId: from, toMemberId: to, ...(draft.expense ? { expenseId: draft.expense.id } : {}) }, { onSuccess: onClose });
  }

  return (
    <ConfirmDialog
      open
      title={t(`expenses.settlements.dialog.${draft.mode}`)}
      confirmLabel={t(editing ? "expenses.settlements.saveEdit" : "expenses.settlements.save")}
      cancelLabel={t("common.cancel")}
      pending={mutation.isPending}
      confirmDisabled={!ready}
      onConfirm={submit}
      onCancel={onClose}
    >
      <div className="flex flex-col gap-3" data-testid="settlement-form">
        {draft.expense ? (
          <p className="text-sm text-muted" data-testid="settlement-for-expense">
            {t("expenses.settlements.paysExpense", { description: draft.expense.description })} {t(from === me ? "expenses.settlements.debtMe" : "expenses.settlements.debt", debtParams)}
          </p>
        ) : null}
        <SelectField label={t("expenses.settlements.from")} value={from} disabled={fromLocked} onChange={(event) => setFrom(event.target.value)} options={[choose, ...people.map(option)]} />
        <SelectField label={t("expenses.settlements.to")} value={to} disabled={toLocked} onChange={(event) => setTo(event.target.value)} options={[choose, ...people.map(option)]} />
        {samePerson ? (
          <p role="alert" className="text-sm text-danger">
            {t("expenses.settlements.samePerson")}
          </p>
        ) : null}
        <TextField label={t("expenses.form.amount", { currency })} inputMode="decimal" value={amountText} onChange={(event) => setAmountText(event.target.value)} />
        {debtCents !== undefined && amountCents !== null && amountCents > debtCents ? (
          <p className="text-sm text-muted" data-testid="settlement-over-debt">
            {t(from === me ? "expenses.settlements.overDebtMe" : "expenses.settlements.overDebt", debtParams)}
          </p>
        ) : null}
        <TextField label={t("expenses.form.date")} type="date" value={chosenDate} onChange={(event) => setDate(event.target.value)} />
        <SelectField label={t("expenses.settlements.method")} value={chosenMethod} onChange={(event) => setMethod(event.target.value)} options={methods.map((value) => ({ value, label: t(`expenses.method.${value}`) }))} />
        <TextField label={t("expenses.settlements.note")} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
        {mutation.isError ? (
          <p role="alert" className="text-sm text-danger" data-testid="settlement-error">
            {failureText(mutation.error, t)}
          </p>
        ) : null}
        {editing && isSettlementConflict(mutation.error) ? (
          <Button variant="secondary" className="self-start" onClick={onReload} data-testid="settlement-reload">
            {t("expenses.settlements.reload")}
          </Button>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
