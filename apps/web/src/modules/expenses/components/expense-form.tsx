import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import type { Member } from "@fogarr/core/contract";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useExpenseDraft } from "@fogarr/module-expenses/client/use-expense-draft";
import { useCreateExpense, useUpdateExpense } from "@fogarr/module-expenses/client/use-expenses";
import { useRecreateRecurringSeries } from "@fogarr/module-expenses/client/use-recurring";
import { useDismissReceiptReview, useOcrStatus, useReceiptReview, useReceiptScan } from "@fogarr/module-expenses/client/use-receipt";
import { useExpensesSettings, useMemberProfiles } from "@fogarr/module-expenses/client/use-settings";
import { useSplitEditor } from "@fogarr/module-expenses/client/use-split-editor";
import { useCreateTag, useTags } from "@fogarr/module-expenses/client/use-tags";
import { DEFAULT_CATEGORY_KEY } from "@fogarr/module-expenses/domain/categories";
import { checkExpenseDraft, DESCRIPTION_MAX, expenseCreateInput, expenseUpdateInput, NOTES_MAX } from "@fogarr/module-expenses/domain/expense-draft";
import { latestExpenseDate } from "@fogarr/module-expenses/domain/policy";
import { followsLinesAtStart, itemizesAfterAssigning, receiptSubmission } from "@fogarr/module-expenses/domain/receipt-draft";
import { accountlessHint, defaultDraft, draftFromSplits, formatAmountInput, type SplitDraft } from "@fogarr/module-expenses/domain/split-draft";
import { recalculateExpenseSplit } from "@fogarr/module-expenses/domain/receipt";
import { SplitError, type SplitPart, type SplitProfile } from "@fogarr/module-expenses/domain/splits";
import { EXPENSE_RECURRING_UNITS, type ExpenseRecurringUnit } from "@fogarr/module-expenses/domain/recurring";
import { recreateDraft, recurringRecreateInput } from "@fogarr/module-expenses/domain/recurring-draft";
import { SUPPORTED_SPLIT_STRATEGIES, type Category, type Expense, type InputSplitStrategy, type ReceiptScan, type RecurringSeries, type Tag } from "@fogarr/module-expenses/domain/types";
import { errorCode, errorText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, cn, SelectField, TextField } from "@/ui";
import { ColorDot } from "./color-dot";
import { ReceiptSection } from "./receipt-section";
import { useMoney } from "./use-money";
import { useRecurrenceLabel } from "./use-recurrence-label";

interface FormData {
  members: Member[];
  categories: Category[];
  tags: Tag[];
  profiles: SplitProfile[];
  defaultStrategy: "EQUAL" | "SHARES";
  timezone: string;
  currency: string;
  /** La instancia lee tickets (RF-GAS-31). Mientras no se sabe, no se ofrece. */
  ocrEnabled: boolean;
}

interface ExpenseFormProps {
  household: HouseholdView;
  /** El gasto que se edita; sin él, el formulario es un alta. */
  expense?: Expense;
  /**
   * «Terminar y crear otra igual» (RF-GAS-51 CA12): la serie que se termina. El formulario se
   * precarga con ella y, al guardar, la termina y crea la nueva (sin gasto inicial).
   */
  replaces?: RecurringSeries;
  onSaved(expense: Expense): void;
  /** Con `replaces`, en lugar de `onSaved`: la serie nueva ya existe y la antigua está terminada. */
  onReplaced?(): void;
  onCancel(): void;
  /**
   * Edición rechazada porque otra persona cambió el gasto (409 `EXPENSE_CONFLICT`, RF-GAS-04
   * CA5): la página vuelve a leerlo y monta otro formulario con la versión nueva.
   */
  onReload?(): void;
  /**
   * Lectura hecha por el servidor en segundo plano (RF-GAS-75 CA2): se enseña al abrir como
   * «Ticket detectado», sin volver a leer. «Descartar» la descarta también en el servidor.
   */
  storedScan?: ReceiptScan | null;
}

/**
 * Formulario de alta y de edición de un gasto (apartado 6.1 de la especificación, en una
 * sola página): descripción, importe, fecha, categoría, quién pagó, reparto con la parte de
 * cada uno en vivo, ticket (foto, lectura y desglose por líneas, apartado 6.2), etiquetas y
 * notas. Valida y construye la entrada con el dominio compartido (`expense-draft`,
 * `split-draft`, `receipt-draft`, a través de `useExpenseDraft`), igual que la aplicación;
 * quien decide es el servidor.
 *
 * El gasto se fija al abrir: si la consulta se vuelve a leer mientras se edita, lo tecleado no
 * se pierde y la versión enviada (`expectedUpdatedAt`) sigue siendo la de la apertura. Tras un
 * 409, «Volver a cargar» (`onReload`) es lo único que cambia de versión.
 */
export function ExpenseForm(props: ExpenseFormProps) {
  const t = useTranslations();
  const { household } = props;
  const detail = useHousehold(household.id);
  const members = useMembers(household.id, { includeInactive: true });
  const categories = useCategories(household.id);
  const tags = useTags(household.id);
  const profiles = useMemberProfiles(household.id);
  const settings = useExpensesSettings(household.id);
  // Si el estado del OCR no llega, el formulario funciona igual, sin lectura de tickets.
  const ocr = useOcrStatus(household.id);
  const queries = [detail, members, categories, tags, profiles, settings];

  if (queries.some((query) => query.isError)) {
    return (
      <Card>
        <p role="alert" className="text-sm text-danger">
          {t("expenses.form.loadError")}
        </p>
        <Button variant="secondary" className="self-start" onClick={() => queries.forEach((query) => void query.refetch())}>
          {t("common.retry")}
        </Button>
      </Card>
    );
  }
  if (!detail.data || !members.data || !categories.data || !tags.data || !profiles.data || !settings.data) {
    return <p className="text-sm text-muted">{t("common.loading")}</p>;
  }
  const strategy = settings.data.defaultSplitStrategy === "SHARES" ? "SHARES" : "EQUAL";
  return (
    <LoadedForm
      {...props}
      data={{
        members: members.data.items,
        categories: categories.data.items,
        tags: tags.data.items,
        profiles: profiles.data.items,
        defaultStrategy: strategy,
        timezone: detail.data.timezone,
        currency: props.expense?.currency ?? detail.data.currency,
        ocrEnabled: ocr.data?.enabled === true,
      }}
    />
  );
}

function LoadedForm({ household, expense: openedExpense, replaces, onSaved, onReplaced, onCancel, onReload, data, storedScan = null }: ExpenseFormProps & { data: FormData }) {
  const t = useTranslations();
  const { money, decimal } = useMoney();
  const ruleLabel = useRecurrenceLabel();
  const create = useCreateExpense();
  const update = useUpdateExpense();
  const recreateSeries = useRecreateRecurringSeries();
  const createTag = useCreateTag();
  const mutation = openedExpense ? update : replaces ? recreateSeries : create;

  // Identificador de cliente del alta: un reenvío (doble pulsación, reintento tras un corte)
  // devuelve el mismo gasto en vez de duplicarlo (RF-GAS-01 CA6).
  const [clientId] = useState(() => createId());
  // Versión del gasto con la que se abrió el formulario: si otra persona lo cambia mientras
  // tanto, el servidor rechaza la edición en vez de pisar su cambio (RF-GAS-04 CA5). Una lectura
  // nueva de la consulta no cambia ni la versión ni lo tecleado.
  const [expense] = useState(openedExpense);
  // «Hoy» en la zona del hogar, fijado al abrir el formulario.
  const [today] = useState(() => todayIn(data.timezone, new Date()));
  // La serie nueva, precargada con la que se termina (RF-GAS-51 CA12), fijada al abrir.
  const [recreate] = useState(() =>
    replaces && !openedExpense
      ? recreateDraft(replaces, {
          today,
          activeMemberIds: data.members.filter((member) => member.status === "ACTIVE").map((member) => member.id),
          selfMemberId: household.member.id,
          categoryIds: data.categories.map((category) => category.id),
          fallbackCategoryId: data.categories.find((category) => category.key === DEFAULT_CATEGORY_KEY)?.id ?? data.categories[0]?.id ?? "",
          tagIds: data.tags.map((tag) => tag.id),
          decimalSeparator: decimal,
        })
      : null,
  );
  const [newTag, setNewTag] = useState("");
  // En una edición, el reparto solo se envía si se ha tocado: si no, al cambiar el importe
  // el servidor reaplica la estrategia guardada (RF-GAS-17).
  const [splitTouched, setSplitTouched] = useState(!expense);
  // Si el reparto de un alta no se ha personalizado, un gasto recurrente se crea sin lista
  // de participantes: cada ocurrencia se repartirá entre quienes toque ese día (RF-GAS-51 CA6).
  const [splitEdited, setSplitEdited] = useState(false);
  // Recurrencia (RF-GAS-51): con una serie viva solo cabe conservarla ("keep") o terminarla.
  const liveSeries = expense?.recurrence?.status === "ACTIVE" || expense?.recurrence?.status === "PAUSED" ? expense.recurrence : null;
  const [recurrence, setRecurrence] = useState<"none" | "keep" | ExpenseRecurringUnit>(recreate ? recreate.unit : liveSeries ? "keep" : "none");
  const recurrenceHint = recreate
    ? t("expenses.form.recreateRecurrenceHint")
    : recurrence === "keep"
      ? null
      : recurrence === "none"
        ? liveSeries
          ? t("expenses.form.recurrenceEndHint")
          : null
        : t("expenses.form.recurrenceHint");
  const canRecur = household.type !== "EPHEMERAL" && can(household, "expenses.recurring.manage");

  // Ticket (apartado 6.2): foto, lectura por OCR y desglose. Lo leído es una propuesta: no
  // toca el formulario hasta «Usar estos datos».
  const scanner = useReceiptScan(household.id);
  // Asignar una línea a alguien pasa el reparto a «Por líneas» (RF-GAS-26 CA7): con otra
  // estrategia la asignación no cambiaría ninguna parte. Se llama desde un manejador, cuando
  // `editor` y `touch` ya existen.
  const review = useReceiptReview(expense?.receiptLines ?? [], decimal, {
    onAssigned: (lines) => {
      if (personal || !itemizesAfterAssigning(editor.draft.strategy, lines)) return;
      touch();
      editor.setStrategy("ITEMIZED");
    },
  });
  const dismiss = useDismissReceiptReview();
  // La lectura hecha en segundo plano se enseña al abrir, sin volver a leer (RF-GAS-75 CA2).
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current || !storedScan) return;
    shown.current = true;
    scanner.show(storedScan);
  }, [storedScan, scanner]);
  const [receiptAttachmentId, setReceiptAttachmentId] = useState<string | null>(expense?.receiptAttachmentId ?? null);
  const [scanId, setScanId] = useState<string | null>(null);
  /** Categoría puesta por el OCR: lleva la insignia «Auto» hasta que el usuario la cambie (RF-GAS-24 CA2). */
  const [autoCategory, setAutoCategory] = useState(false);
  const hasLines = review.lines.length > 0;
  // Campos del gasto; mientras haya líneas y el usuario no fije otro importe, el importe es su
  // suma (RF-GAS-25 CA2).
  const draftFields = useExpenseDraft(
    () => recreate?.fields ?? ({
      description: expense?.description ?? "",
      amountText: expense ? formatAmountInput(expense.amountCents, decimal) : "",
      date: expense?.date ?? today,
      categoryId: expense?.categoryId ?? data.categories.find((category) => category.key === DEFAULT_CATEGORY_KEY)?.id ?? data.categories[0]?.id ?? "",
      paidByMemberId: expense?.paidByMemberId ?? household.member.id,
      notes: expense?.notes ?? "",
      tagIds: expense?.tags.map((tag) => tag.id) ?? [],
    }),
    { followLines: followsLinesAtStart(expense), lines: { count: review.lines.length, totalCents: review.summary.linesTotalCents, dirty: review.dirty }, decimalSeparator: decimal },
  );
  const { fields, set } = draftFields;

  const active = data.members.filter((member) => member.status === "ACTIVE");
  // Pueden participar los miembros activos y quienes ya tenían parte (aunque hayan salido).
  // `members` llega en orden canónico: es el que decide el céntimo sobrante.
  const allowed = useMemo(
    () => data.members.filter((member) => member.status === "ACTIVE" || expense?.splits.some((split) => split.memberId === member.id)).map((member) => member.id),
    [data.members, expense],
  );
  const allowedMembers = data.members.filter((member) => allowed.includes(member.id));
  const payers = data.members.filter((member) => member.status === "ACTIVE" || member.id === expense?.paidByMemberId);

  const personal = household.type === "PERSONAL";
  const amountCents = checkExpenseDraft(fields, { today, split: null }).amountCents;
  const initialDraft = useMemo<SplitDraft>(
    () =>
      expense
        ? draftFromSplits(expense.splitStrategy, expense.splits, decimal, (expense.receiptLines?.length ?? 0) > 0)
        : (recreate?.split ?? defaultDraft(data.defaultStrategy, data.profiles)),
    [expense, recreate, decimal, data.defaultStrategy, data.profiles],
  );
  // Quien deja de participar (al marcar, desmarcar o cambiar de estrategia) sale de las líneas
  // del ticket: nunca se envían asignados que no participan (RF-GAS-26 CA4).
  const editor = useSplitEditor(initialDraft, amountCents, allowed, data.profiles, review.summary.itemized, { onParticipantsChange: review.keepParticipants });
  const { draft, preview } = editor;

  // Sin tocar el reparto de un gasto guardado, la vista previa es la que hará el servidor al
  // reaplicar la estrategia con el importe nuevo.
  let parts: SplitPart[] | null = preview.parts;
  let splitError: string | null = preview.error;
  if (expense && !splitTouched && amountCents !== null) {
    try {
      const activeIds = new Set(active.map((member) => member.id));
      // Un gasto «Por líneas» se recalcula también cuando cambian sus líneas (RF-GAS-17).
      const recalculates = amountCents !== expense.amountCents || (review.dirty && expense.splitStrategy === "ITEMIZED");
      parts = recalculates ? recalculateExpenseSplit(amountCents, expense.splitStrategy, expense.splits.map((split) => ({ ...split, active: activeIds.has(split.memberId) })), review.summary.itemized) : expense.splits;
      splitError = null;
    } catch (error) {
      parts = null;
      splitError = error instanceof SplitError ? error.code : "SPLIT_INVALID";
    }
  }
  const partOf = (memberId: string) => parts?.find((part) => part.memberId === memberId)?.amountCents;
  const touch = () => {
    setSplitTouched(true);
    setSplitEdited(true);
  };
  const valued = draft.strategy === "CUSTOM" || draft.strategy === "PERCENT" || draft.strategy === "SHARES";
  // Quienes participan en el gasto: a ellos, y solo a ellos, se les asignan líneas (RF-GAS-26 CA4).
  const participantIds = expense && !splitTouched ? expense.splits.map((split) => split.memberId) : draft.participants;
  const participants = allowedMembers.filter((member) => participantIds.includes(member.id));
  // Participa alguien sin cuenta (un niño, sin tutores en el MVP): se desaconseja y se propone
  // repartir por pesos entre los adultos o quitarlo, sin bloquear el guardado (RF-GAS-18 CA4).
  const hint = personal
    ? null
    : accountlessHint(
        participantIds,
        allowedMembers.map((member) => ({ id: member.id, hasAccount: member.hasAccount, active: member.status === "ACTIVE" })),
        parts,
      );
  const nameList = (ids: readonly string[]) => ids.map((id) => allowedMembers.find((member) => member.id === id)?.displayName ?? "").join(", ");
  const strategies: InputSplitStrategy[] = hasLines || draft.strategy === "ITEMIZED" ? [...SUPPORTED_SPLIT_STRATEGIES, "ITEMIZED"] : [...SUPPORTED_SPLIT_STRATEGIES];
  const linesValid = review.summary.inputs !== null;
  // Qué reparto se envía, con las mismas reglas que la aplicación: en el hogar personal, ninguno
  // (el gasto es entero de su dueño, RF-GAS-03); en una edición, solo si se ha tocado (si no, el
  // servidor reaplica la estrategia guardada, RF-GAS-17). Además, un alta recurrente cuyo reparto
  // no se ha personalizado va sin lista, para que cada ocurrencia se reparta entre quienes toque
  // ese día (RF-GAS-51 CA6; la aplicación no crea series).
  // Al sustituir una serie, solo si la antigua era «todos» (CA12).
  const everyone = !expense && recurrence !== "none" && recurrence !== "keep" && !splitEdited && (!recreate || recreate.split === null);
  const sendsSplit = !personal && splitTouched && !everyone;
  const check = checkExpenseDraft(fields, {
    today,
    split: sendsSplit ? preview : null,
    // La primera fecha de la serie nueva tiene sus propios límites (RF-GAS-51 CA12).
    ...(recreate ? { dateBounds: recreate.bounds } : {}),
    ...(personal ? {} : { lines: review.summary.itemized, participantIds }),
  });
  // Un reparto que no se envía (hogar personal, serie sin personalizar) no bloquea el guardado;
  // el de un gasto guardado sin tocar sí, porque es lo que hará el servidor (como la aplicación).
  if (!sendsSplit && !(expense && !splitTouched)) splitError = null;
  // Lo que el dominio no admite del reparto (sin importe, el problema es el importe).
  if (splitError === null && check.problems.split) splitError = check.problems.split;
  const canSubmit = check.valid && splitError === null && linesValid && !scanner.busy && !mutation.isPending;
  const noCategories = data.categories.length === 0;
  const conflict = mutation.isError && errorCode(mutation.error) === "EXPENSE_CONFLICT";

  /** «Usar estos datos» (RF-GAS-24 CA2): importe propuesto (RF-GAS-25 CA2), líneas, categoría sugerida, fecha y, si estaba vacía, la descripción. */
  function applyScan(scan: ReceiptScan): void {
    review.replace(scan.lines);
    setReceiptAttachmentId(scan.attachmentId);
    setScanId(scan.id);
    if (draftFields.applyScan(scan, data.categories.map((category) => category.id)).autoCategory) setAutoCategory(true);
    // El desglose se abre en modo «Por líneas» (apartado 6.2); en el hogar personal no hay reparto.
    if (!personal && scan.lines.length > 0) {
      touch();
      editor.setStrategy("ITEMIZED");
    }
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canSubmit || amountCents === null) return;
    const split = sendsSplit ? preview.input : null;
    // Lo que se envía del ticket: solo lo que ha cambiado; en un alta, lo que haya (RF-GAS-32).
    const receipt = receiptSubmission({
      editing: expense !== undefined,
      attachmentId: receiptAttachmentId,
      initialAttachmentId: expense?.receiptAttachmentId ?? null,
      scanId,
      lines: review.summary.inputs,
      dirty: review.dirty,
    });
    if (replaces && recreate) {
      const unit = recurrence === "none" || recurrence === "keep" ? recreate.unit : recurrence;
      recreateSeries.mutate(
        { householdId: household.id, seriesId: replaces.id, ...recurringRecreateInput(fields, { amountCents, split, unit, every: recreate.every }) },
        { onSuccess: () => onReplaced?.() },
      );
      return;
    }
    const extra = receipt ? { receipt } : {};
    const rule = recurrence !== "none" && recurrence !== "keep" ? { recurrence: { unit: recurrence } } : {};
    if (expense) {
      // Solo se envía la recurrencia si cambia: `null` termina la serie viva.
      const change = liveSeries ? (recurrence === "none" ? { recurrence: null } : {}) : rule;
      update.mutate(
        { householdId: household.id, expenseId: expense.id, ...expenseUpdateInput(fields, { amountCents, split, expectedUpdatedAt: expense.updatedAt }), ...extra, ...change },
        { onSuccess: onSaved },
      );
    } else {
      create.mutate({ householdId: household.id, ...expenseCreateInput(fields, { id: clientId, amountCents, split }), ...extra, ...rule }, { onSuccess: onSaved });
    }
  }

  function addTag(): void {
    const name = newTag.trim();
    if (!name || createTag.isPending) return;
    createTag.mutate(
      { householdId: household.id, name },
      {
        onSuccess: (tag) => {
          draftFields.update((current) => ({ tagIds: [...current.tagIds, tag.id] }));
          setNewTag("");
        },
      },
    );
  }

  const remainingText = () => {
    if (preview.remaining === null || preview.remaining === 0 || !splitTouched) return null;
    if (draft.strategy === "CUSTOM") {
      return preview.remaining > 0 ? t("expenses.form.missing", { amount: money(preview.remaining, data.currency) }) : t("expenses.form.over", { amount: money(-preview.remaining, data.currency) });
    }
    const points = Math.abs(preview.remaining) / 100;
    return preview.remaining > 0 ? t("expenses.form.missingPercent", { percent: points }) : t("expenses.form.overPercent", { percent: points });
  };
  const remaining = remainingText();
  // Las etiquetas del gasto que ya no están en la lista (recién creadas en otra pestaña) no se pierden.
  const tagChoices = [...data.tags, ...(expense?.tags.filter((tag) => !data.tags.some((known) => known.id === tag.id)) ?? [])];

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} data-testid="expense-form" noValidate>
      {recreate && (recreate.payerReplaced || recreate.removedMemberIds.length > 0) ? (
        <p role="note" className="rounded-card border border-primary p-3 text-sm" data-testid="recreate-members-note">
          {[
            recreate.payerReplaced ? t("expenses.form.recreatePayerReplaced") : null,
            recreate.removedMemberIds.length > 0 ? t("expenses.form.recreateRemoved", { count: recreate.removedMemberIds.length, names: recreate.removedMemberIds.map((id) => data.members.find((member) => member.id === id)?.displayName ?? "").join(", ") }) : null,
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
      ) : null}
      <Card>
        <TextField label={t("expenses.form.description")} value={fields.description} onChange={(event) => set("description", event.target.value)} required maxLength={DESCRIPTION_MAX} autoComplete="off" />
        <TextField
          label={t("expenses.form.amount", { currency: data.currency })}
          value={fields.amountText}
          // El usuario fija el importe: deja de seguir a la suma de líneas (RF-GAS-27).
          onChange={(event) => draftFields.typeAmount(event.target.value)}
          inputMode="decimal"
          required
          autoComplete="off"
          placeholder={`0${decimal}00`}
          {...(fields.amountText.trim() !== "" && amountCents === null ? { hint: t("expenses.form.amountInvalid"), "aria-invalid": true } : {})}
        />
        {/* Una fecha a más de un día en el futuro no se puede guardar (RF-GAS-01 CA3): el campo lo dice. */}
        {/* Al sustituir una serie, la fecha es la primera de la nueva: desde la próxima pendiente de la antigua (RF-GAS-51 CA12). */}
        <TextField
          label={recreate ? t("expenses.form.recreateStart") : t("expenses.form.date")}
          type="date"
          value={fields.date}
          {...(recreate ? { min: recreate.bounds.min, max: recreate.bounds.max } : { max: latestExpenseDate(today) })}
          onChange={(event) => set("date", event.target.value || (recreate ? recreate.bounds.min : today))}
          required
          {...(check.problems.date ? { hint: t(`expenses.errors.${check.problems.date}`), "aria-invalid": true } : recreate ? { hint: t("expenses.form.recreateStartHint") } : {})}
        />
        <SelectField
          label={t("expenses.form.paidBy")}
          value={fields.paidByMemberId}
          onChange={(event) => set("paidByMemberId", event.target.value)}
          options={payers.map((member) => ({ value: member.id, label: member.isSelf ? `${member.displayName} (${t("core.member.you")})` : member.displayName }))}
        />
      </Card>

      {/* Una serie no copia el ticket (RF-GAS-51 CA5): al sustituirla no hay ticket que poner. */}
      {recreate ? null : (
      <ReceiptSection
        householdId={household.id}
        currency={data.currency}
        ocrEnabled={data.ocrEnabled}
        editing={expense !== undefined}
        scanner={scanner}
        review={review}
        participants={household.type === "PERSONAL" ? [] : participants}
        selfMemberId={household.member.id}
        attachmentId={receiptAttachmentId}
        onAttachment={setReceiptAttachmentId}
        onUse={applyScan}
        onDiscard={(scan) => {
          if (storedScan && scan.id === storedScan.id) dismiss.mutate({ householdId: household.id, scanId: scan.id });
        }}
        storedScanId={storedScan?.id ?? null}
        amountCents={amountCents}
        itemized={expense && !splitTouched ? expense.splitStrategy === "ITEMIZED" : draft.strategy === "ITEMIZED"}
        onUseLinesTotal={draftFields.followLinesTotal}
      />
      )}

      <Card title={t("expenses.form.category")}>
        {autoCategory ? (
          <p className="self-start rounded-full border border-primary px-2 text-xs font-medium text-primary" data-testid="category-auto">
            {t("expenses.receipt.auto")}
          </p>
        ) : null}
        {/* Sin categorías no se puede guardar (RF-GAS-01): se dice por qué, en vez de solo desactivar el botón. */}
        {noCategories ? (
          <p className="text-sm text-danger" data-testid="expense-no-categories">
            {t("expenses.form.noCategories")}
          </p>
        ) : null}
        <fieldset aria-label={t("expenses.form.category")} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" data-testid="category-picker">
          {data.categories.map((category) => (
            <button
              key={category.id}
              type="button"
              aria-pressed={category.id === fields.categoryId}
              onClick={() => {
                setAutoCategory(false);
                set("categoryId", category.id);
              }}
              className={cn(
                "flex min-h-11 items-center gap-2 rounded-card border border-border px-3 text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                category.id === fields.categoryId ? "border-primary bg-background font-medium" : "hover:bg-background",
              )}
            >
              <span aria-hidden="true">{category.emoji}</span>
              <span className="min-w-0 flex-1 truncate">{category.name}</span>
              <ColorDot color={category.hex} />
            </button>
          ))}
        </fieldset>
      </Card>

      {/* En el hogar personal el gasto es entero de su dueño: no hay nada que repartir (RF-GAS-03). */}
      {household.type !== "PERSONAL" ? (
      <Card title={t("expenses.form.split")}>
        <SelectField
          label={t("expenses.form.strategy")}
          value={draft.strategy}
          onChange={(event) => {
            touch();
            editor.setStrategy(event.target.value as InputSplitStrategy);
          }}
          options={strategies.map((value) => ({ value, label: t(`expenses.strategy.${value}`) }))}
        />
        <ul className="flex flex-col gap-2" data-testid="split-editor">
          {allowedMembers.map((member) => {
            const included = draft.participants.includes(member.id);
            const part = partOf(member.id);
            const label = member.status === "ACTIVE" ? member.displayName : t("expenses.form.formerMember", { name: member.displayName });
            return (
              <li key={member.id} className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-member={member.displayName}>
                <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
                  <input
                    type={draft.strategy === "EXCLUSIVE" ? "radio" : "checkbox"}
                    name="split-participant"
                    className="size-4 accent-primary"
                    checked={included}
                    onChange={(event) => {
                      touch();
                      const included = draft.strategy === "EXCLUSIVE" ? true : event.target.checked;
                      editor.toggle(member.id, included);
                    }}
                  />
                  <span className="truncate text-sm font-medium">{label}</span>
                </label>
                {valued && included ? (
                  <input
                    aria-label={t(`expenses.form.valueOf.${draft.strategy}`, { name: member.displayName })}
                    className="min-h-11 w-24 rounded-card border border-border bg-background px-3 text-right text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    inputMode={draft.strategy === "SHARES" ? "numeric" : "decimal"}
                    value={draft.values[member.id] ?? ""}
                    onChange={(event) => {
                      touch();
                      editor.setValue(member.id, event.target.value);
                    }}
                  />
                ) : null}
                <span className="w-24 text-right text-sm tabular-nums text-muted" data-testid="split-part">
                  {part === undefined ? "—" : money(part, data.currency)}
                </span>
              </li>
            );
          })}
        </ul>
        {hint ? (
          <div role="note" className="flex flex-col gap-2 rounded-card border border-primary p-3" data-testid="split-accountless-hint">
            <p className="text-sm">{t("expenses.form.accountlessHint", { count: hint.accountless.length, names: nameList(hint.accountless) })}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                data-testid="split-accountless-shares"
                onClick={() => {
                  touch();
                  editor.shareAmong(hint.adults);
                }}
              >
                {t("expenses.form.accountlessShares")}
              </Button>
              {hint.canExclude ? (
                <Button
                  variant="secondary"
                  data-testid="split-accountless-exclude"
                  onClick={() => {
                    touch();
                    editor.exclude(hint.accountless);
                  }}
                >
                  {t("expenses.form.accountlessExclude", { names: nameList(hint.accountless) })}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        {remaining ? (
          <p aria-live="polite" className="text-sm text-danger" data-testid="split-remaining">
            {remaining}
          </p>
        ) : splitError && amountCents !== null ? (
          <p aria-live="polite" className="text-sm text-danger" data-testid="split-error">
            {t(`expenses.errors.${splitError}`)}
          </p>
        ) : null}
      </Card>
      ) : null}

      <Card title={t("expenses.form.more")}>
        {canRecur ? (
          <div data-testid="expense-recurrence">
            <SelectField
              label={t("expenses.form.recurrence")}
              value={recurrence}
              onChange={(event) => setRecurrence(event.target.value as typeof recurrence)}
              {...(recurrenceHint ? { hint: recurrenceHint } : {})}
              options={
                recreate
                  ? EXPENSE_RECURRING_UNITS.map((unit) => ({ value: unit, label: ruleLabel(unit, recreate.every) }))
                  : liveSeries
                  ? [
                      { value: "keep", label: ruleLabel(liveSeries.unit, liveSeries.every) },
                      { value: "none", label: t("expenses.form.recurrenceNone") },
                    ]
                  : [{ value: "none", label: t("expenses.form.recurrenceNone") }, ...EXPENSE_RECURRING_UNITS.map((unit) => ({ value: unit, label: ruleLabel(unit, 1) }))]
              }
            />
          </div>
        ) : null}
        {tagChoices.length > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">{t("expenses.form.tags")}</legend>
            <div className="flex flex-wrap gap-2">
              {tagChoices.map((tag) => (
                <label key={tag.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-card border border-border px-3 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={fields.tagIds.includes(tag.id)}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      draftFields.update((current) => ({ tagIds: checked ? [...current.tagIds, tag.id] : current.tagIds.filter((id) => id !== tag.id) }));
                    }}
                  />
                  <ColorDot color={tag.color} />
                  {tag.name}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        {can(household, "expenses.tag.manage") ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-40 flex-1">
              <TextField
                label={t("expenses.form.newTag")}
                value={newTag}
                maxLength={40}
                onChange={(event) => setNewTag(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addTag();
                  }
                }}
              />
            </div>
            <Button variant="secondary" onClick={addTag} disabled={newTag.trim().length === 0 || createTag.isPending}>
              {t("expenses.form.addTag")}
            </Button>
          </div>
        ) : null}
        {createTag.isError ? (
          <p role="alert" className="text-sm text-danger">
            {errorText(createTag.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
        <div className="flex flex-col gap-1">
          <label htmlFor="expense-notes" className="text-sm font-medium">
            {t("expenses.form.notes")}
          </label>
          <textarea
            id="expense-notes"
            rows={3}
            maxLength={NOTES_MAX}
            value={fields.notes}
            onChange={(event) => set("notes", event.target.value)}
            className="w-full rounded-card border border-border bg-background px-3 py-2 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          />
        </div>
      </Card>

      {mutation.isError ? (
        <div className="flex flex-col items-end gap-2">
          <p role="alert" className="text-sm text-danger" data-testid="expense-form-error">
            {errorText(mutation.error) ?? t("core.server.unreachable")}
          </p>
          {/* Otra persona cambió el gasto: reintentar repetiría el 409; hay que volver a cargarlo (RF-GAS-04 CA5). */}
          {conflict && onReload ? (
            <Button variant="secondary" onClick={onReload} data-testid="expense-reload">
              {t("expenses.form.reload")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="secondary" onClick={onCancel} disabled={mutation.isPending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {expense ? t("common.save") : recreate ? t("expenses.form.recreateSubmit") : t("expenses.form.create")}
        </Button>
      </div>
    </form>
  );
}
