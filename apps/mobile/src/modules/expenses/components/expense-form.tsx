import { useEffect, useMemo, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { useServerSupports } from "@fogarr/core/client";
import { expensesContract } from "@fogarr/module-expenses/contract";
import { useExpenseDraft } from "@fogarr/module-expenses/client/use-expense-draft";
import { useUpdateExpense } from "@fogarr/module-expenses/client/use-expenses";
import { useDismissReceiptReview, useReceiptReview, useReceiptScan } from "@fogarr/module-expenses/client/use-receipt";
import { useSplitEditor } from "@fogarr/module-expenses/client/use-split-editor";
import { DEFAULT_CATEGORY_KEY, TAG_NAME_MAX } from "@fogarr/module-expenses/domain/categories";
import { checkExpenseDraft, expenseCreateInput, expenseUpdateInput } from "@fogarr/module-expenses/domain/expense-draft";
import { recalculateExpenseSplit } from "@fogarr/module-expenses/domain/receipt";
import { followsLinesAtStart, itemizesAfterAssigning, receiptSubmission } from "@fogarr/module-expenses/domain/receipt-draft";
import { accountlessHint, defaultDraft, draftFromSplits, formatAmountInput, type SplitDraft } from "@fogarr/module-expenses/domain/split-draft";
import { SplitError, type SplitPart } from "@fogarr/module-expenses/domain/splits";
import { SUPPORTED_SPLIT_STRATEGIES, type Expense, type InputSplitStrategy, type ReceiptScan } from "@fogarr/module-expenses/domain/types";
import type { UploadFile } from "@/core/attachments";
import { Field } from "@/core/components";
import { useOutbox } from "@/core/outbox";
import { Button, Card, Chip, Text, useTheme } from "@/ui";
import { backgroundScanFor, useBackgroundScanSupported, useCreateTagNow, useExpenseCreate, useReceiptAttach, type ExpenseFormData } from "../data/hooks";
import { canCreateExpense, isPersonal } from "../data/view";
import { errorInfo, errorMessage } from "./errors";
import { useMoney } from "./format";
import { ReceiptSection, type ReceiptPhoto } from "./receipt-section";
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
  /** Al abrir, leer el ticket ya guardado del gasto («Leer ticket» desde el detalle). */
  autoRead?: boolean;
  /**
   * Lectura hecha por el servidor en segundo plano (RF-GAS-75 CA2): se enseña al abrir como
   * «Ticket detectado», sin volver a leer. «Descartar» la descarta también en el servidor.
   */
  storedScan?: ReceiptScan | null;
}

/**
 * Alta y edición de un gasto en una pantalla (apartado 6.1, sin teclado numérico propio):
 * importe, descripción, fecha, categoría, quién pagó, ticket (foto, lectura y desglose por
 * líneas), reparto con la parte de cada uno en vivo, etiquetas (también una nueva, con conexión)
 * y notas. Las reglas
 * son las del dominio compartido (`expense-draft`, `split-draft`, `receipt-draft`); quien
 * decide es el servidor.
 *
 * El alta va SIEMPRE por la cola (también sin conexión, RF-GAS-75 CA1) con su `id` de cliente;
 * una foto del ticket que no se subió para leerla va detrás, por la cola, y se vincula al gasto
 * al llegar (CA2). La edición exige conexión y lleva `expectedUpdatedAt` (CA5, RF-GAS-04 CA5).
 *
 * El gasto se fija al abrir: la cola invalida TODAS las consultas cada vez que envía algo, y
 * una lectura nueva del gasto no debe borrar lo tecleado ni cambiar la versión enviada. Tras un
 * 409, «Volver a cargar» (`onReload`) es lo único que cambia de versión (cambia la `key`).
 */
export function ExpenseForm({ householdId, data, expense: openedExpense, online, onDone, onReload, autoRead = false, storedScan = null }: ExpenseFormProps) {
  const t = useTranslations();
  const { colors, radii, spacing, typography } = useTheme();
  const { money, decimal } = useMoney();
  const create = useExpenseCreate(householdId);
  const attach = useReceiptAttach(householdId);
  const update = useUpdateExpense();
  const dismiss = useDismissReceiptReview();
  const outbox = useOutbox();
  const backgroundScan = useBackgroundScanSupported();
  // Adjuntar la foto del ticket por la cola necesita `setReceipt` (revisión 19) en el servidor.
  const canPhoto = useServerSupports(expensesContract.expenses.setReceipt) && outbox.active;
  const { household } = data;
  // Versión del gasto con la que se abrió el formulario (RF-GAS-04 CA5).
  const [expense] = useState(openedExpense);
  const personal = isPersonal(household);
  const currency = expense?.currency ?? household.currency;
  const me = household.member.id;

  // Identificador de cliente del alta: el reintento de la cola devuelve el mismo gasto (RF-GAS-01 CA6).
  const [clientId] = useState(() => createId());
  // «Hoy» en la zona del hogar, fijado al abrir el formulario.
  const [today] = useState(() => todayIn(household.timezone, new Date()));
  const yesterday = addToPlainDate(today, { days: -1 });
  // Ticket (apartado 6.2): foto, lectura por OCR y desglose. Lo leído es una propuesta: no
  // toca el formulario hasta «Usar estos datos».
  const scanner = useReceiptScan(householdId);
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
  const initialAttachmentId = expense?.receiptAttachmentId ?? null;
  /** Ticket ya guardado que el gasto conserva (se quita con «Quitar la foto»). */
  const [savedAttachmentId, setSavedAttachmentId] = useState<string | null>(initialAttachmentId);
  /** Foto nueva de este formulario; `attachmentId` si ya se subió para leerla. */
  const [photo, setPhoto] = useState<ReceiptPhoto | null>(null);
  const [scanId, setScanId] = useState<string | null>(null);
  /** Categoría puesta por el OCR: lleva la insignia «Auto» hasta que el usuario la cambie (RF-GAS-24 CA2). */
  const [autoCategory, setAutoCategory] = useState(false);
  const hasLines = review.lines.length > 0;
  // Campos del gasto; mientras haya líneas y el usuario no fije otro importe, el importe es su
  // suma (RF-GAS-25 CA2). Las mismas reglas que la web (`useExpenseDraft`).
  const draftFields = useExpenseDraft(
    () => ({
      description: expense?.description ?? "",
      amountText: expense ? formatAmountInput(expense.amountCents, decimal) : "",
      date: expense?.date ?? today,
      categoryId: expense?.categoryId ?? data.categories.find((category) => category.key === DEFAULT_CATEGORY_KEY)?.id ?? data.categories[0]?.id ?? "",
      paidByMemberId: expense?.paidByMemberId ?? me,
      notes: expense?.notes ?? "",
      tagIds: expense?.tags.map((tag) => tag.id) ?? [],
    }),
    { followLines: followsLinesAtStart(expense), lines: { count: review.lines.length, totalCents: review.summary.linesTotalCents, dirty: review.dirty }, decimalSeparator: decimal },
  );
  const { fields, set } = draftFields;
  // En una edición, el reparto solo se envía si se toca: si no, el servidor reaplica la
  // estrategia guardada al cambiar el importe (RF-GAS-17).
  const [splitTouched, setSplitTouched] = useState(!expense);
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<{ message: string; conflict: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  // Etiqueta nueva al vuelo (RF-GAS-47): con conexión y directa, nunca por la cola.
  const createTag = useCreateTagNow(householdId);
  const managesTags = household.permissions.includes("expenses.tag.manage");
  const [newTag, setNewTag] = useState("");
  const addTag = () => {
    const name = newTag.trim();
    if (!online || !name || createTag.isPending) return;
    createTag.create(name, (tag) => {
      draftFields.update((current) => ({ tagIds: current.tagIds.includes(tag.id) ? current.tagIds : [...current.tagIds, tag.id] }));
      setNewTag("");
    });
  };

  // Pueden participar los miembros activos y quienes ya tenían parte (aunque hayan salido), en
  // el orden canónico en que llegan: es el que decide el céntimo sobrante (RF-GAS-16).
  const allowedMembers = useMemo(
    () => data.members.filter((member) => member.status === "ACTIVE" || expense?.splits.some((split) => split.memberId === member.id)),
    [data.members, expense],
  );
  const allowed = useMemo(() => allowedMembers.map((member) => member.id), [allowedMembers]);
  const payers = data.members.filter((member) => member.status === "ACTIVE" || member.id === expense?.paidByMemberId);
  const initialDraft = useMemo<SplitDraft>(
    () => (expense ? draftFromSplits(expense.splitStrategy, expense.splits, decimal, (expense.receiptLines?.length ?? 0) > 0) : defaultDraft(data.defaultStrategy, data.profiles)),
    [expense, decimal, data.defaultStrategy, data.profiles],
  );
  const sendsSplit = !personal && splitTouched;
  const preliminary = checkExpenseDraft(fields, { today, split: null });
  // Quien deja de participar (al marcar, desmarcar o cambiar de estrategia) sale de las líneas
  // del ticket: el alta encolada nunca lleva asignados que no participan (RF-GAS-26 CA4).
  const editor = useSplitEditor(initialDraft, preliminary.amountCents, allowed, data.profiles, review.summary.itemized, { onParticipantsChange: review.keepParticipants });
  // Quienes participan en el gasto: a ellos, y solo a ellos, se les asignan líneas (RF-GAS-26 CA4).
  const participantIds = expense && !splitTouched ? expense.splits.map((split) => split.memberId) : editor.draft.participants;
  const check = checkExpenseDraft(fields, {
    today,
    split: sendsSplit ? editor.preview : null,
    ...(personal ? {} : { lines: review.summary.itemized, participantIds }),
  });
  const amountCents = check.amountCents;

  // Sin tocar el reparto de un gasto guardado, la vista previa es lo que hará el servidor al
  // reaplicar la estrategia con el importe nuevo (RF-GAS-17).
  let parts: readonly SplitPart[] | null = editor.preview.parts;
  let keptSplitError: string | null = null;
  if (expense && !splitTouched && amountCents !== null) {
    try {
      const active = new Set(data.members.filter((member) => member.status === "ACTIVE").map((member) => member.id));
      // Un gasto «Por líneas» se recalcula también cuando cambian sus líneas (RF-GAS-17).
      const recalculates = amountCents !== expense.amountCents || (review.dirty && expense.splitStrategy === "ITEMIZED");
      parts = recalculates
        ? recalculateExpenseSplit(amountCents, expense.splitStrategy, expense.splits.map((split) => ({ ...split, active: active.has(split.memberId) })), review.summary.itemized)
        : expense.splits;
    } catch (error) {
      parts = null;
      keptSplitError = error instanceof SplitError ? error.code : "SPLIT_INVALID";
    }
  }
  const touch = () => setSplitTouched(true);
  const participants = allowedMembers.filter((member) => participantIds.includes(member.id));
  const strategies: InputSplitStrategy[] = hasLines || editor.draft.strategy === "ITEMIZED" ? [...SUPPORTED_SPLIT_STRATEGIES, "ITEMIZED"] : [...SUPPORTED_SPLIT_STRATEGIES];
  const linesValid = review.summary.inputs !== null;
  const itemized = expense && !splitTouched ? expense.splitStrategy === "ITEMIZED" : editor.draft.strategy === "ITEMIZED";

  /**
   * «Leer ticket»: la foto nueva se sube por la cola y se espera (si no sale, se queda en el
   * formulario); un ticket ya subido se lee sin volver a subirlo (RF-GAS-28 CA1).
   */
  function read(target: ReceiptPhoto | null): void {
    void scanner.start(async () => {
      if (target?.attachmentId) return { id: target.attachmentId };
      if (target) {
        const attachment = await outbox.uploadNow({ householdId, file: target.file });
        setPhoto((current) => (current?.uri === target.uri ? { ...current, attachmentId: attachment.id } : current));
        return attachment;
      }
      if (savedAttachmentId) return { id: savedAttachmentId };
      throw new Error("No hay foto del ticket");
    });
  }

  function pick(file: UploadFile): void {
    const next: ReceiptPhoto = { uri: file.uri, file, attachmentId: null };
    setPhoto(next);
    setScanId(null);
    // Con conexión y OCR, la foto se lee nada más hacerla (apartado 6.2, paso 2); sin conexión
    // se queda en el formulario y se enviará con el gasto.
    if (online && data.ocrEnabled) read(next);
  }

  // «Leer ticket» desde el detalle: abre la edición y lee el ticket guardado. Con una lectura
  // hecha en segundo plano («Ticket leído: revisar»), la enseña sin volver a leer.
  const autoReadDone = useRef(false);
  useEffect(() => {
    if (autoReadDone.current) return;
    if (storedScan) {
      autoReadDone.current = true;
      scanner.show(storedScan);
      return;
    }
    if (!autoRead || !online || !data.ocrEnabled || !savedAttachmentId) return;
    autoReadDone.current = true;
    read(null);
    // Solo al abrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** «Descartar» la lectura hecha en segundo plano: deja de pedir revisión (RF-GAS-75 CA2). */
  function discard(scan: ReceiptScan): void {
    if (storedScan && scan.id === storedScan.id) dismiss.mutate({ householdId, scanId: scan.id });
  }

  /** «Usar estos datos» (RF-GAS-24 CA2): importe propuesto (RF-GAS-25 CA2), líneas, categoría sugerida, fecha y, si estaba vacía, la descripción. */
  function applyScan(scan: ReceiptScan): void {
    review.replace(scan.lines);
    if (photo) setPhoto({ ...photo, attachmentId: scan.attachmentId });
    else setSavedAttachmentId(scan.attachmentId);
    setScanId(scan.id);
    if (draftFields.applyScan(scan, data.categories.map((category) => category.id)).autoCategory) setAutoCategory(true);
    // El desglose se abre en modo «Por líneas» (apartado 6.2); en el hogar personal no hay reparto.
    if (!personal && scan.lines.length > 0) {
      touch();
      editor.setStrategy("ITEMIZED");
    }
  }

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
  const blocked = saving || update.isPending || scanner.busy || (editing ? !online : !create.available || !canCreateExpense(household));
  const show = (field: keyof typeof check.problems) => (submitted && check.problems[field] ? t(`expenses.errors.${check.problems[field]}`) : null);

  async function save(): Promise<void> {
    setSubmitted(true);
    setFailure(null);
    if (!check.valid || keptSplitError !== null || amountCents === null || !linesValid) return;
    const split = sendsSplit ? editor.preview.input : null;
    // La foto nueva que no se subió para leerla se encola aparte, DESPUÉS del gasto (RF-GAS-75 CA2).
    const pendingPhoto = photo && !photo.attachmentId ? photo.file : null;
    const receipt = receiptSubmission({
      editing,
      attachmentId: photo ? (photo.attachmentId ?? initialAttachmentId) : savedAttachmentId,
      initialAttachmentId,
      scanId,
      lines: review.summary.inputs,
      dirty: review.dirty,
    });
    if (!editing) {
      setSaving(true);
      try {
        const input = { ...expenseCreateInput(fields, { id: clientId, amountCents, split }), id: clientId, ...(receipt ? { receipt } : {}) };
        // La foto sin leer se lee sola al llegar si se hizo sin conexión o si su envío no sale a
        // la primera, y se avisa para revisarla (RF-GAS-75 CA2).
        await create.create(input, { description: fields.description.trim(), amount: money(amountCents, currency) }, pendingPhoto, {
          backgroundScan: pendingPhoto ? backgroundScanFor(backgroundScan, online) : null,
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
      { householdId, expenseId: expense.id, ...expenseUpdateInput(fields, { amountCents, split, expectedUpdatedAt: expense.updatedAt }), ...(receipt ? { receipt } : {}) },
      {
        onSuccess: (saved) => {
          // La foto nueva sin subir va por la cola, comparando con el ticket que quedó guardado.
          if (pendingPhoto) void attach.attach(saved, pendingPhoto).catch(() => undefined);
          onDone();
        },
        onError: (error) => setFailure({ message: errorMessage(t, error), conflict: errorInfo(error).code === "EXPENSE_CONFLICT" }),
      },
    );
  }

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
  const memberLabel = (member: (typeof data.members)[number]) =>
    member.status === "ACTIVE" ? (member.isSelf ? `${member.displayName} (${t("core.member.you")})` : member.displayName) : t("expenses.form.formerMember", { name: member.displayName });

  return (
    <View style={{ gap: spacing.lg }} testID="expense-form">
      <Card>
        <Field
          label={t("expenses.form.amount", { currency })}
          value={fields.amountText}
          // El usuario fija el importe: deja de seguir a la suma de líneas (RF-GAS-27).
          onChangeText={draftFields.typeAmount}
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

      <Card title={autoCategory ? `${t("expenses.form.category")} · ${t("expenses.receipt.auto")}` : t("expenses.form.category")}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }} testID="category-picker">
          {data.categories.map((category) => (
            <Chip
              key={category.id}
              label={`${category.emoji} ${category.name}`}
              selected={category.id === fields.categoryId}
              onPress={() => {
                setAutoCategory(false);
                set("categoryId", category.id);
              }}
              testID={`category-${category.key ?? category.id}`}
            />
          ))}
        </View>
      </Card>

      <Card title={t("expenses.receipt.title")}>
        <ReceiptSection
          householdId={householdId}
          currency={currency}
          ocrEnabled={data.ocrEnabled}
          online={online}
          canPhoto={canPhoto}
          scanner={scanner}
          review={review}
          participants={participants}
          selfMemberId={me}
          photo={photo}
          savedAttachmentId={savedAttachmentId}
          onPick={pick}
          onRemovePhoto={() => {
            setPhoto(null);
            setSavedAttachmentId(null);
          }}
          onRead={() => read(photo)}
          onUse={applyScan}
          onDiscard={discard}
          storedScanId={storedScan?.id ?? null}
          amountCents={amountCents}
          itemized={itemized}
          onUseLinesTotal={draftFields.followLinesTotal}
        />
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
            strategies={strategies}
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
            accountless={
              hint
                ? {
                    message: t("expenses.form.accountlessHint", { count: hint.accountless.length, names: nameList(hint.accountless) }),
                    sharesLabel: t("expenses.form.accountlessShares"),
                    excludeLabel: hint.canExclude ? t("expenses.form.accountlessExclude", { names: nameList(hint.accountless) }) : null,
                    onShares: () => {
                      touch();
                      editor.shareAmong(hint.adults);
                    },
                    onExclude: () => {
                      touch();
                      editor.exclude(hint.accountless);
                    },
                  }
                : null
            }
          />
        </Card>
      )}

      <Card title={t("expenses.form.more")}>
        {data.tags.length > 0 || managesTags ? (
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
                    onPress={() => draftFields.update((current) => ({ tagIds: selected ? current.tagIds.filter((id) => id !== tag.id) : [...current.tagIds, tag.id] }))}
                  />
                );
              })}
            </View>
            {managesTags ? (
              <View style={{ gap: spacing.xs }} testID="tag-create">
                <Field
                  label={t("expenses.form.newTag")}
                  value={newTag}
                  onChangeText={(text) => {
                    setNewTag(text);
                    if (createTag.error) createTag.reset();
                  }}
                  maxLength={TAG_NAME_MAX}
                  autoCapitalize="sentences"
                  editable={online}
                  returnKeyType="done"
                  onSubmitEditing={addTag}
                  testID="tag-create-name"
                />
                <Button
                  label={t("expenses.form.addTag")}
                  variant="secondary"
                  onPress={addTag}
                  disabled={!online || newTag.trim().length === 0 || createTag.isPending}
                  testID="tag-create-submit"
                />
                {online ? null : <Text variant="muted" testID="tag-create-offline">{t("expenses.app.tagNeedsConnection")}</Text>}
                {createTag.error ? (
                  <Text variant="danger" accessibilityLiveRegion="polite" testID="tag-create-error">
                    {errorMessage(t, createTag.error)}
                  </Text>
                ) : null}
              </View>
            ) : null}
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
