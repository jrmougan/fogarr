import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import type { Member } from "@fogarr/core/contract";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useCreateExpense, useUpdateExpense } from "@fogarr/module-expenses/client/use-expenses";
import { useDismissReceiptReview, useOcrStatus, useReceiptReview, useReceiptScan } from "@fogarr/module-expenses/client/use-receipt";
import { useExpensesSettings, useMemberProfiles } from "@fogarr/module-expenses/client/use-settings";
import { useSplitEditor } from "@fogarr/module-expenses/client/use-split-editor";
import { useCreateTag, useTags } from "@fogarr/module-expenses/client/use-tags";
import { DEFAULT_CATEGORY_KEY } from "@fogarr/module-expenses/domain/categories";
import { MAX_FUTURE_DAYS } from "@fogarr/module-expenses/domain/policy";
import { defaultDraft, draftFromSplits, formatAmountInput, parseAmount, type SplitDraft } from "@fogarr/module-expenses/domain/split-draft";
import { recalculateExpenseSplit, type ExpenseSplitInput } from "@fogarr/module-expenses/domain/receipt";
import { MAX_AMOUNT_CENTS, SplitError, type SplitPart, type SplitProfile } from "@fogarr/module-expenses/domain/splits";
import { EXPENSE_RECURRING_UNITS, type ExpenseRecurringUnit } from "@fogarr/module-expenses/domain/recurring";
import { SUPPORTED_SPLIT_STRATEGIES, type Category, type Expense, type InputSplitStrategy, type ReceiptScan, type Tag } from "@fogarr/module-expenses/domain/types";
import { errorText } from "@/core/api";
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
  onSaved(expense: Expense): void;
  onCancel(): void;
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
 * notas. La vista previa usa las reglas del dominio; quien decide es el servidor.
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

/** El reparto del borrador como entrada de la API (copia mutable). */
function apiSplit(input: ExpenseSplitInput) {
  return { strategy: input.strategy, participants: input.participants.map((participant) => ({ ...participant })) };
}

function LoadedForm({ household, expense, onSaved, onCancel, data, storedScan = null }: ExpenseFormProps & { data: FormData }) {
  const t = useTranslations();
  const { money, decimal } = useMoney();
  const ruleLabel = useRecurrenceLabel();
  const create = useCreateExpense();
  const update = useUpdateExpense();
  const createTag = useCreateTag();
  const mutation = expense ? update : create;

  // Identificador de cliente del alta: un reenvío (doble pulsación, reintento tras un corte)
  // devuelve el mismo gasto en vez de duplicarlo (RF-GAS-01 CA6).
  const [clientId] = useState(() => createId());
  // Versión del gasto con la que se abrió el formulario: si otra persona lo cambia mientras
  // tanto, el servidor rechaza la edición en vez de pisar su cambio (RF-GAS-04 CA5).
  const [loadedAt] = useState(() => expense?.updatedAt);
  // «Hoy» en la zona del hogar, fijado al abrir el formulario.
  const [today] = useState(() => todayIn(data.timezone, new Date()));
  const [description, setDescription] = useState(expense?.description ?? "");
  const [amountText, setAmountText] = useState(expense ? formatAmountInput(expense.amountCents, decimal) : "");
  const [date, setDate] = useState(expense?.date ?? today);
  const [categoryId, setCategoryId] = useState(expense?.categoryId ?? data.categories.find((category) => category.key === DEFAULT_CATEGORY_KEY)?.id ?? data.categories[0]?.id ?? "");
  const [paidBy, setPaidBy] = useState(expense?.paidByMemberId ?? household.member.id);
  const [notes, setNotes] = useState(expense?.notes ?? "");
  const [tagIds, setTagIds] = useState<string[]>(expense?.tags.map((tag) => tag.id) ?? []);
  const [newTag, setNewTag] = useState("");
  // En una edición, el reparto solo se envía si se ha tocado: si no, al cambiar el importe
  // el servidor reaplica la estrategia guardada (RF-GAS-17).
  const [splitTouched, setSplitTouched] = useState(!expense);
  // Si el reparto de un alta no se ha personalizado, un gasto recurrente se crea sin lista
  // de participantes: cada ocurrencia se repartirá entre quienes toque ese día (RF-GAS-51 CA6).
  const [splitEdited, setSplitEdited] = useState(false);
  // Recurrencia (RF-GAS-51): con una serie viva solo cabe conservarla ("keep") o terminarla.
  const liveSeries = expense?.recurrence?.status === "ACTIVE" || expense?.recurrence?.status === "PAUSED" ? expense.recurrence : null;
  const [recurrence, setRecurrence] = useState<"none" | "keep" | ExpenseRecurringUnit>(liveSeries ? "keep" : "none");
  const recurrenceHint = recurrence === "keep" ? null : recurrence === "none" ? (liveSeries ? t("expenses.form.recurrenceEndHint") : null) : t("expenses.form.recurrenceHint");
  const canRecur = household.type !== "EPHEMERAL" && can(household, "expenses.recurring.manage");

  // Ticket (apartado 6.2): foto, lectura por OCR y desglose. Lo leído es una propuesta: no
  // toca el formulario hasta «Usar estos datos».
  const scanner = useReceiptScan(household.id);
  const review = useReceiptReview(expense?.receiptLines ?? [], decimal);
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
  // Mientras haya líneas y el usuario no haya fijado otro importe, el importe es su suma (RF-GAS-25 CA2).
  const storedLinesTotal = (expense?.receiptLines ?? []).reduce((sum, line) => sum + line.totalCents, 0);
  const [followLines, setFollowLines] = useState(expense ? (expense.receiptLines?.length ?? 0) > 0 && storedLinesTotal === expense.amountCents : true);
  const linesTotal = review.summary.linesTotalCents;
  const hasLines = review.lines.length > 0;
  // Estado ajustado durante el render (sin efecto): solo cambia cuando la suma deja de coincidir.
  const followedText = followLines && review.dirty && hasLines && linesTotal > 0 && linesTotal <= MAX_AMOUNT_CENTS ? formatAmountInput(linesTotal, decimal) : null;
  if (followedText !== null && followedText !== amountText) setAmountText(followedText);

  const active = data.members.filter((member) => member.status === "ACTIVE");
  // Pueden participar los miembros activos y quienes ya tenían parte (aunque hayan salido).
  // `members` llega en orden canónico: es el que decide el céntimo sobrante.
  const allowed = useMemo(
    () => data.members.filter((member) => member.status === "ACTIVE" || expense?.splits.some((split) => split.memberId === member.id)).map((member) => member.id),
    [data.members, expense],
  );
  const allowedMembers = data.members.filter((member) => allowed.includes(member.id));
  const payers = data.members.filter((member) => member.status === "ACTIVE" || member.id === expense?.paidByMemberId);

  const parsed = amountText.trim() === "" ? null : parseAmount(amountText);
  const amountCents = parsed !== null && parsed > 0 && parsed <= MAX_AMOUNT_CENTS ? parsed : null;
  const initialDraft = useMemo<SplitDraft>(
    () => (expense ? draftFromSplits(expense.splitStrategy, expense.splits, decimal, (expense.receiptLines?.length ?? 0) > 0) : defaultDraft(data.defaultStrategy, data.profiles)),
    [expense, decimal, data.defaultStrategy, data.profiles],
  );
  const editor = useSplitEditor(initialDraft, amountCents, allowed, data.profiles, review.summary.itemized);
  const { draft, preview } = editor;

  // Sin tocar el reparto de un gasto guardado, la vista previa es la que hará el servidor al
  // reaplicar la estrategia con el importe nuevo.
  let parts: SplitPart[] | null = preview.parts;
  let splitError = preview.error;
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
  const strategies: InputSplitStrategy[] = hasLines || draft.strategy === "ITEMIZED" ? [...SUPPORTED_SPLIT_STRATEGIES, "ITEMIZED"] : [...SUPPORTED_SPLIT_STRATEGIES];
  const linesValid = review.summary.inputs !== null;
  const canSubmit = description.trim().length > 0 && amountCents !== null && categoryId !== "" && splitError === null && linesValid && !scanner.busy && !mutation.isPending;

  /** «Usar estos datos» (RF-GAS-24 CA2): importe, líneas, categoría sugerida, fecha y, si estaba vacía, la descripción. */
  function applyScan(scan: ReceiptScan): void {
    review.replace(scan.lines);
    setReceiptAttachmentId(scan.attachmentId);
    setScanId(scan.id);
    const total = scan.totalCents > 0 ? scan.totalCents : scan.linesTotalCents;
    if (total > 0 && total <= MAX_AMOUNT_CENTS) setAmountText(formatAmountInput(total, decimal));
    setFollowLines(scan.mismatchCents === 0);
    if (scan.date) setDate(scan.date);
    if (scan.suggestedCategoryId && data.categories.some((category) => category.id === scan.suggestedCategoryId)) {
      setCategoryId(scan.suggestedCategoryId);
      setAutoCategory(true);
    }
    if (description.trim() === "" && scan.store) setDescription(scan.store.slice(0, 200));
    // El desglose se abre en modo «Por líneas» (apartado 6.2); en el hogar personal no hay reparto.
    if (household.type !== "PERSONAL" && scan.lines.length > 0) {
      touch();
      editor.setStrategy("ITEMIZED");
    }
  }

  /** Lo que se envía del ticket: solo lo que ha cambiado; en un alta, lo que haya. */
  function receiptInput() {
    const lines = review.summary.inputs ?? [];
    const receipt = {
      ...(receiptAttachmentId !== (expense?.receiptAttachmentId ?? null) ? { attachmentId: receiptAttachmentId } : {}),
      ...(scanId ? { scanId } : {}),
      ...(review.dirty && (expense || lines.length > 0) ? { lines: lines.map((line) => ({ ...line, assigneeMemberIds: [...(line.assigneeMemberIds ?? [])] })) } : {}),
    };
    return Object.keys(receipt).length > 0 ? { receipt } : {};
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canSubmit || amountCents === null) return;
    const common = { description: description.trim(), amountCents, date, categoryId, paidByMemberId: paidBy, notes: notes.trim() || null, tagIds, ...receiptInput() };
    const rule = recurrence !== "none" && recurrence !== "keep" ? { recurrence: { unit: recurrence } } : {};
    if (expense) {
      // Solo se envía la recurrencia si cambia: `null` termina la serie viva.
      const change = liveSeries ? (recurrence === "none" ? { recurrence: null } : {}) : rule;
      update.mutate({ householdId: household.id, expenseId: expense.id, ...common, ...change, ...(loadedAt ? { expectedUpdatedAt: loadedAt } : {}), ...(splitTouched && preview.input ? { split: apiSplit(preview.input) } : {}) }, { onSuccess: onSaved });
    } else if (preview.input) {
      const everyone = recurrence !== "none" && !splitEdited;
      create.mutate({ householdId: household.id, id: clientId, ...common, ...rule, ...(everyone ? {} : { split: apiSplit(preview.input) }) }, { onSuccess: onSaved });
    }
  }

  function addTag(): void {
    const name = newTag.trim();
    if (!name || createTag.isPending) return;
    createTag.mutate(
      { householdId: household.id, name },
      {
        onSuccess: (tag) => {
          setTagIds((current) => [...current, tag.id]);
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
      <Card>
        <TextField label={t("expenses.form.description")} value={description} onChange={(event) => setDescription(event.target.value)} required maxLength={200} autoComplete="off" />
        <TextField
          label={t("expenses.form.amount", { currency: data.currency })}
          value={amountText}
          onChange={(event) => {
            // El usuario fija el importe: deja de seguir a la suma de líneas (RF-GAS-27).
            setFollowLines(false);
            setAmountText(event.target.value);
          }}
          inputMode="decimal"
          required
          autoComplete="off"
          placeholder={`0${decimal}00`}
          {...(amountText.trim() !== "" && amountCents === null ? { hint: t("expenses.form.amountInvalid"), "aria-invalid": true } : {})}
        />
        <TextField label={t("expenses.form.date")} type="date" value={date} max={addToPlainDate(today, { days: MAX_FUTURE_DAYS })} onChange={(event) => setDate(event.target.value || today)} required />
        <SelectField
          label={t("expenses.form.paidBy")}
          value={paidBy}
          onChange={(event) => setPaidBy(event.target.value)}
          options={payers.map((member) => ({ value: member.id, label: member.isSelf ? `${member.displayName} (${t("core.member.you")})` : member.displayName }))}
        />
      </Card>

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
        onUseLinesTotal={() => {
          setFollowLines(true);
          setAmountText(formatAmountInput(linesTotal, decimal));
        }}
      />

      <Card title={t("expenses.form.category")}>
        {autoCategory ? (
          <p className="self-start rounded-full border border-primary px-2 text-xs font-medium text-primary" data-testid="category-auto">
            {t("expenses.receipt.auto")}
          </p>
        ) : null}
        <fieldset aria-label={t("expenses.form.category")} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" data-testid="category-picker">
          {data.categories.map((category) => (
            <button
              key={category.id}
              type="button"
              aria-pressed={category.id === categoryId}
              onClick={() => {
                setAutoCategory(false);
                setCategoryId(category.id);
              }}
              className={cn(
                "flex min-h-11 items-center gap-2 rounded-card border border-border px-3 text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                category.id === categoryId ? "border-primary bg-background font-medium" : "hover:bg-background",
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
                      // Quien deja de participar sale de las líneas del ticket.
                      const next = draft.strategy === "EXCLUSIVE" ? [member.id] : included ? [...draft.participants, member.id] : draft.participants.filter((id) => id !== member.id);
                      review.keepParticipants(next);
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
                liveSeries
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
                    checked={tagIds.includes(tag.id)}
                    onChange={(event) => setTagIds((current) => (event.target.checked ? [...current, tag.id] : current.filter((id) => id !== tag.id)))}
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
            maxLength={2000}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            className="w-full rounded-card border border-border bg-background px-3 py-2 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          />
        </div>
      </Card>

      {mutation.isError ? (
        <p role="alert" className="text-sm text-danger" data-testid="expense-form-error">
          {errorText(mutation.error) ?? t("core.server.unreachable")}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="secondary" onClick={onCancel} disabled={mutation.isPending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {expense ? t("common.save") : t("expenses.form.create")}
        </Button>
      </div>
    </form>
  );
}
