import { useMemo, useState } from "react";
import { TextInput, View } from "react-native";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { useUpdateExpense } from "@fogarr/module-expenses/client/use-expenses";
import { useSplitEditor } from "@fogarr/module-expenses/client/use-split-editor";
import { DEFAULT_CATEGORY_KEY } from "@fogarr/module-expenses/domain/categories";
import { checkExpenseDraft, expenseCreateInput, expenseUpdateInput, type ExpenseDraftFields } from "@fogarr/module-expenses/domain/expense-draft";
import { recalculateExpenseSplit } from "@fogarr/module-expenses/domain/receipt";
import { defaultDraft, draftFromSplits, formatAmountInput, type SplitDraft } from "@fogarr/module-expenses/domain/split-draft";
import { SplitError, type SplitPart } from "@fogarr/module-expenses/domain/splits";
import type { Expense } from "@fogarr/module-expenses/domain/types";
import { Field } from "@/core/components";
import { Button, Card, Chip, Text, useTheme } from "@/ui";
import { useExpenseCreate, type ExpenseFormData } from "../data/hooks";
import { canCreateExpense, isPersonal } from "../data/view";
import { errorInfo, errorMessage } from "./errors";
import { useMoney } from "./format";
import { SplitEditor } from "./split-editor";

interface ExpenseFormProps {
  householdId: string;
  data: ExpenseFormData;
  /** El gasto que se edita; sin él, es un alta. */
  expense?: Expense;
  online: boolean;
  /** Alta encolada o edición guardada. */
  onDone(): void;
  /** Edición rechazada porque otra persona cambió el gasto: volver a cargarlo (RF-GAS-04 CA5). */
  onReload?(): void;
}

/**
 * Alta y edición de un gasto en una pantalla (apartado 6.1, sin teclado numérico propio ni
 * ticket todavía): importe, descripción, fecha, categoría, quién pagó, reparto con la parte de
 * cada uno en vivo, etiquetas existentes y notas. Las reglas son las del dominio compartido
 * (`expense-draft`, `split-draft`); quien decide es el servidor.
 *
 * El alta va SIEMPRE por la cola (también sin conexión, RF-GAS-75 CA1) con su `id` de cliente;
 * la edición exige conexión y lleva `expectedUpdatedAt` (RF-GAS-75 CA5, RF-GAS-04 CA5).
 */
export function ExpenseForm({ householdId, data, expense, online, onDone, onReload }: ExpenseFormProps) {
  const t = useTranslations();
  const { colors, radii, spacing, typography } = useTheme();
  const { money, decimal } = useMoney();
  const create = useExpenseCreate(householdId);
  const update = useUpdateExpense();
  const { household } = data;
  const personal = isPersonal(household);
  const currency = expense?.currency ?? household.currency;
  const me = household.member.id;

  // Identificador de cliente del alta: el reintento de la cola devuelve el mismo gasto (RF-GAS-01 CA6).
  const [clientId] = useState(() => createId());
  // «Hoy» en la zona del hogar, fijado al abrir el formulario.
  const [today] = useState(() => todayIn(household.timezone, new Date()));
  const yesterday = addToPlainDate(today, { days: -1 });
  const [fields, setFields] = useState<ExpenseDraftFields>(() => ({
    description: expense?.description ?? "",
    amountText: expense ? formatAmountInput(expense.amountCents, decimal) : "",
    date: expense?.date ?? today,
    categoryId: expense?.categoryId ?? data.categories.find((category) => category.key === DEFAULT_CATEGORY_KEY)?.id ?? data.categories[0]?.id ?? "",
    paidByMemberId: expense?.paidByMemberId ?? me,
    notes: expense?.notes ?? "",
    tagIds: expense?.tags.map((tag) => tag.id) ?? [],
  }));
  const set = <K extends keyof ExpenseDraftFields>(key: K, value: ExpenseDraftFields[K]) => setFields((current) => ({ ...current, [key]: value }));
  // En una edición, el reparto solo se envía si se toca: si no, el servidor reaplica la
  // estrategia guardada al cambiar el importe (RF-GAS-17).
  const [splitTouched, setSplitTouched] = useState(!expense);
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<{ message: string; conflict: boolean } | null>(null);
  const [saving, setSaving] = useState(false);

  // Pueden participar los miembros activos y quienes ya tenían parte (aunque hayan salido), en
  // el orden canónico en que llegan: es el que decide el céntimo sobrante (RF-GAS-16).
  const allowedMembers = useMemo(
    () => data.members.filter((member) => member.status === "ACTIVE" || expense?.splits.some((split) => split.memberId === member.id)),
    [data.members, expense],
  );
  const allowed = useMemo(() => allowedMembers.map((member) => member.id), [allowedMembers]);
  const payers = data.members.filter((member) => member.status === "ACTIVE" || member.id === expense?.paidByMemberId);
  const initialDraft = useMemo<SplitDraft>(
    () => (expense ? draftFromSplits(expense.splitStrategy, expense.splits, decimal) : defaultDraft(data.defaultStrategy, data.profiles)),
    [expense, decimal, data.defaultStrategy, data.profiles],
  );
  const sendsSplit = !personal && splitTouched;
  const preliminary = checkExpenseDraft(fields, { today, split: null });
  const editor = useSplitEditor(initialDraft, preliminary.amountCents, allowed, data.profiles);
  const check = checkExpenseDraft(fields, { today, split: sendsSplit ? editor.preview : null });
  const amountCents = check.amountCents;

  // Sin tocar el reparto de un gasto guardado, la vista previa es lo que hará el servidor al
  // reaplicar la estrategia con el importe nuevo (RF-GAS-17).
  let parts: readonly SplitPart[] | null = editor.preview.parts;
  let keptSplitError: string | null = null;
  if (expense && !splitTouched && amountCents !== null) {
    try {
      const active = new Set(data.members.filter((member) => member.status === "ACTIVE").map((member) => member.id));
      parts =
        amountCents === expense.amountCents
          ? expense.splits
          : recalculateExpenseSplit(amountCents, expense.splitStrategy, expense.splits.map((split) => ({ ...split, active: active.has(split.memberId) })), []);
    } catch (error) {
      parts = null;
      keptSplitError = error instanceof SplitError ? error.code : "SPLIT_INVALID";
    }
  }
  const touch = () => setSplitTouched(true);

  const remaining = editor.preview.remaining;
  const splitMessage = (() => {
    if (!sendsSplit) return keptSplitError ? t(`expenses.errors.${keptSplitError}`) : null;
    if (remaining !== null && remaining !== 0 && amountCents !== null) {
      if (editor.draft.strategy === "CUSTOM") {
        return remaining > 0 ? t("expenses.form.missing", { amount: money(remaining, currency) }) : t("expenses.form.over", { amount: money(-remaining, currency) });
      }
      const points = Math.abs(remaining) / 100;
      return remaining > 0 ? t("expenses.form.missingPercent", { percent: points }) : t("expenses.form.overPercent", { percent: points });
    }
    return check.problems.split ? t(`expenses.errors.${check.problems.split}`) : null;
  })();

  const editing = expense !== undefined;
  // El botón solo se desactiva si no se puede guardar de ninguna manera; si falta algo, pulsarlo dice qué.
  const blocked = saving || update.isPending || (editing ? !online : !create.available || !canCreateExpense(household));
  const show = (field: keyof typeof check.problems) => (submitted && check.problems[field] ? t(`expenses.errors.${check.problems[field]}`) : null);

  async function save(): Promise<void> {
    setSubmitted(true);
    setFailure(null);
    if (!check.valid || keptSplitError !== null || amountCents === null) return;
    const split = sendsSplit ? editor.preview.input : null;
    if (!editing) {
      setSaving(true);
      try {
        await create.create(expenseCreateInput(fields, { id: clientId, amountCents, split }), {
          description: fields.description.trim(),
          amount: money(amountCents, currency),
        });
        onDone();
      } catch (error) {
        setFailure({ message: errorMessage(t, error), conflict: false });
      } finally {
        setSaving(false);
      }
      return;
    }
    update.mutate(
      { householdId, expenseId: expense.id, ...expenseUpdateInput(fields, { amountCents, split, expectedUpdatedAt: expense.updatedAt }) },
      {
        onSuccess: onDone,
        onError: (error) => setFailure({ message: errorMessage(t, error), conflict: errorInfo(error).code === "EXPENSE_CONFLICT" }),
      },
    );
  }

  const memberLabel = (member: (typeof data.members)[number]) =>
    member.status === "ACTIVE" ? (member.isSelf ? `${member.displayName} (${t("core.member.you")})` : member.displayName) : t("expenses.form.formerMember", { name: member.displayName });

  return (
    <View style={{ gap: spacing.lg }} testID="expense-form">
      <Card>
        <Field
          label={t("expenses.form.amount", { currency })}
          value={fields.amountText}
          onChangeText={(text) => set("amountText", text)}
          keyboardType="decimal-pad"
          placeholder={`0${decimal}00`}
          invalid={show("amount") !== null}
          testID="expense-amount"
        />
        {show("amount") ? <Text variant="danger">{t("expenses.form.amountInvalid")}</Text> : null}
        <Field
          label={t("expenses.form.description")}
          value={fields.description}
          onChangeText={(text) => set("description", text)}
          autoCapitalize="sentences"
          autoCorrect
          maxLength={200}
          invalid={show("description") !== null}
          testID="expense-description"
        />
        {show("description") ? <Text variant="danger">{show("description")}</Text> : null}
        <Field
          label={t("expenses.form.date")}
          value={fields.date}
          onChangeText={(text) => set("date", text.trim())}
          placeholder={t("expenses.app.datePlaceholder")}
          keyboardType="numbers-and-punctuation"
          invalid={show("date") !== null}
          testID="expense-date"
        />
        <View style={{ flexDirection: "row", gap: spacing.sm }}>
          <Chip label={t("expenses.app.today")} selected={fields.date === today} onPress={() => set("date", today)} testID="expense-date-today" />
          <Chip label={t("expenses.app.yesterday")} selected={fields.date === yesterday} onPress={() => set("date", yesterday)} testID="expense-date-yesterday" />
        </View>
        {show("date") ? <Text variant="danger">{show("date")}</Text> : null}
      </Card>

      <Card title={t("expenses.form.category")}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }} testID="category-picker">
          {data.categories.map((category) => (
            <Chip
              key={category.id}
              label={`${category.emoji} ${category.name}`}
              selected={category.id === fields.categoryId}
              onPress={() => set("categoryId", category.id)}
              testID={`category-${category.key ?? category.id}`}
            />
          ))}
        </View>
      </Card>

      {personal ? null : (
        <Card title={t("expenses.form.paidBy")}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }} testID="payer-picker">
            {payers.map((member) => (
              <Chip key={member.id} label={memberLabel(member)} selected={member.id === fields.paidByMemberId} onPress={() => set("paidByMemberId", member.id)} testID={`payer-${member.id}`} />
            ))}
          </View>
        </Card>
      )}

      {/* En el hogar personal el gasto es entero de su dueño: no hay nada que repartir (RF-GAS-03). */}
      {personal ? null : (
        <Card title={t("expenses.form.split")}>
          <SplitEditor
            members={allowedMembers.map((member) => ({ id: member.id, label: memberLabel(member), name: member.displayName }))}
            draft={editor.draft}
            parts={parts}
            message={splitMessage}
            money={(cents) => money(cents, currency)}
            onStrategy={(strategy) => {
              touch();
              editor.setStrategy(strategy);
            }}
            onToggle={(memberId, included) => {
              touch();
              editor.toggle(memberId, included);
            }}
            onValue={(memberId, text) => {
              touch();
              editor.setValue(memberId, text);
            }}
          />
        </Card>
      )}

      <Card title={t("expenses.form.more")}>
        {data.tags.length > 0 ? (
          <View style={{ gap: spacing.xs }}>
            <Text variant="muted">{t("expenses.form.tags")}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }} testID="tag-picker">
              {data.tags.map((tag) => {
                const selected = fields.tagIds.includes(tag.id);
                return (
                  <Chip
                    key={tag.id}
                    label={tag.name}
                    selected={selected}
                    onPress={() => set("tagIds", selected ? fields.tagIds.filter((id) => id !== tag.id) : [...fields.tagIds, tag.id])}
                  />
                );
              })}
            </View>
          </View>
        ) : null}
        <Text variant="muted">{t("expenses.form.notes")}</Text>
        <TextInput
          accessibilityLabel={t("expenses.form.notes")}
          value={fields.notes}
          onChangeText={(text) => set("notes", text)}
          multiline
          maxLength={2000}
          placeholderTextColor={colors.textMuted}
          testID="expense-notes"
          style={{
            minHeight: MIN_TOUCH_TARGET * 2,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: radii.md,
            padding: spacing.md,
            color: colors.text,
            backgroundColor: colors.surface,
            fontSize: typography.size.md,
            textAlignVertical: "top",
          }}
        />
        <Text variant="muted">{t("expenses.app.moreInWeb")}</Text>
      </Card>

      {failure ? (
        <View style={{ gap: spacing.sm }}>
          <Text variant="danger" accessibilityLiveRegion="polite" testID="expense-form-error">
            {failure.message}
          </Text>
          {failure.conflict && onReload ? <Button label={t("expenses.app.reload")} variant="secondary" onPress={onReload} testID="expense-reload" /> : null}
        </View>
      ) : null}
      {editing && !online ? <Text variant="muted">{t("expenses.app.needsConnection")}</Text> : null}
      {!editing && !online ? <Text variant="muted">{t("expenses.app.savedOffline")}</Text> : null}
      <Button
        label={editing ? t("common.save") : t("expenses.form.create")}
        onPress={() => void save()}
        disabled={blocked}
        testID="expense-save"
      />
    </View>
  );
}
