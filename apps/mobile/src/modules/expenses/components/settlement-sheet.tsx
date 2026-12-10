import { useState } from "react";
import { View } from "react-native";
import { useTranslations } from "use-intl";
import { addToPlainDate, isPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { useExpensesSettings } from "@fogarr/module-expenses/client/use-settings";
import { useSettlementActions } from "@fogarr/module-expenses/client/use-settlements";
import { amountFromText } from "@fogarr/module-expenses/domain/expense-draft";
import { latestExpenseDate } from "@fogarr/module-expenses/domain/policy";
import { formatAmountInput } from "@fogarr/module-expenses/domain/split-draft";
import { Field } from "@/core/components";
import { Button, Chip, Sheet, Text, useTheme } from "@/ui";
import type { PlanAction } from "../data/view";
import { errorMessage } from "./errors";
import { useMoney } from "./format";

export interface SettlementPerson {
  memberId: string;
  displayName: string;
  /** `FORMER`: ya no está en el hogar, pero conserva saldo. */
  status: string;
}

export interface SettlementDraft {
  mode: PlanAction;
  fromMemberId?: string;
  toMemberId?: string;
  amountCents?: number;
}

/**
 * Hoja para declarar un pago (RF-GAS-37) o registrar uno recibido (RF-GAS-41, nace
 * confirmado): propone el importe del plan, pero se puede pagar de más o de menos (CA1). Sin
 * gestionar liquidaciones, mi lado del pago es fijo. Si la API falla, el error se queda a la
 * vista y la hoja no se cierra (CA4). Exige conexión. El `id` del pago se genera al abrir la
 * hoja y es el mismo en cada reintento (CA6): si la respuesta se pierde y se pulsa otra vez,
 * el servidor devuelve el pago ya registrado en lugar de registrar otro.
 */
export function SettlementSheet({
  householdId,
  timezone,
  me,
  manages,
  people,
  currency,
  draft,
  online,
  onClose,
}: {
  householdId: string;
  timezone: string;
  me: string;
  manages: boolean;
  people: readonly SettlementPerson[];
  currency: string;
  draft: SettlementDraft;
  online: boolean;
  onClose(): void;
}) {
  const t = useTranslations();
  const { spacing } = useTheme();
  const { decimal } = useMoney();
  const settings = useExpensesSettings(householdId);
  const { create } = useSettlementActions();
  const [today] = useState(() => todayIn(timezone, new Date()));
  const [clientId] = useState(createId);
  const [from, setFrom] = useState(draft.fromMemberId ?? (draft.mode === "pay" ? me : ""));
  const [to, setTo] = useState(draft.toMemberId ?? (draft.mode === "received" ? me : ""));
  const [amountText, setAmountText] = useState(draft.amountCents ? formatAmountInput(draft.amountCents, decimal) : "");
  const [date, setDate] = useState(today);
  const methods = settings.data?.settlementMethods ?? [];
  const [method, setMethod] = useState<string | null>(null);
  const chosenMethod = method ?? (methods.includes("CASH") ? "CASH" : (methods[0] ?? ""));
  const [note, setNote] = useState("");

  const amountCents = amountFromText(amountText);
  const samePerson = from !== "" && from === to;
  const dateValid = isPlainDate(date) && date <= latestExpenseDate(today);
  const ready = from !== "" && to !== "" && !samePerson && amountCents !== null && chosenMethod !== "" && dateValid && online;
  const fromLocked = !manages && draft.mode === "pay";
  const toLocked = !manages && draft.mode === "received";
  const label = (person: SettlementPerson) =>
    person.memberId === me ? `${person.displayName} (${t("core.member.you")})` : person.status === "FORMER" ? t("expenses.form.formerMember", { name: person.displayName }) : person.displayName;

  const picker = (value: string, onChange: (id: string) => void, locked: boolean, testID: string) => (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }} testID={testID}>
      {people.map((person) => (
        <Chip key={person.memberId} label={label(person)} selected={value === person.memberId} disabled={locked} onPress={() => onChange(person.memberId)} testID={`${testID}-${person.memberId}`} />
      ))}
    </View>
  );

  return (
    <Sheet visible title={t(`expenses.settlements.dialog.${draft.mode === "register" ? "pay" : draft.mode}`)} closeLabel={t("expenses.app.close")} onClose={onClose} testID="settlement-sheet">
      <Text variant="muted">{t("expenses.settlements.from")}</Text>
      {picker(from, setFrom, fromLocked, "settlement-from")}
      <Text variant="muted">{t("expenses.settlements.to")}</Text>
      {picker(to, setTo, toLocked, "settlement-to")}
      {samePerson ? <Text variant="danger">{t("expenses.settlements.samePerson")}</Text> : null}
      <Field label={t("expenses.form.amount", { currency })} value={amountText} onChangeText={setAmountText} keyboardType="decimal-pad" invalid={amountText !== "" && amountCents === null} testID="settlement-amount" />
      <Field label={t("expenses.form.date")} value={date} onChangeText={(text) => setDate(text.trim())} keyboardType="numbers-and-punctuation" invalid={!dateValid} />
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        <Chip label={t("expenses.app.today")} selected={date === today} onPress={() => setDate(today)} />
        <Chip label={t("expenses.app.yesterday")} selected={date === addToPlainDate(today, { days: -1 })} onPress={() => setDate(addToPlainDate(today, { days: -1 }))} />
      </View>
      <Text variant="muted">{t("expenses.settlements.method")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
        {methods.map((value) => (
          <Chip key={value} label={t(`expenses.method.${value}`)} selected={chosenMethod === value} onPress={() => setMethod(value)} />
        ))}
      </View>
      <Field label={t("expenses.settlements.note")} value={note} onChangeText={setNote} maxLength={500} autoCapitalize="sentences" />
      {create.isError ? (
        <Text variant="danger" testID="settlement-error">
          {errorMessage(t, create.error)}
        </Text>
      ) : null}
      {!online ? <Text variant="muted">{t("expenses.app.needsConnection")}</Text> : null}
      <Button
        label={t("expenses.settlements.save")}
        disabled={!ready || create.isPending}
        testID="settlement-save"
        onPress={() => {
          if (!ready || amountCents === null) return;
          create.mutate({ householdId, id: clientId, fromMemberId: from, toMemberId: to, amountCents, date, method: chosenMethod, note: note.trim() || null }, { onSuccess: onClose });
        }}
      />
    </Sheet>
  );
}
