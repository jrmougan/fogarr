import { useState } from "react";
import { ActivityIndicator, Image, Linking, Pressable, TextInput, View } from "react-native";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import type { ReceiptReview, ReceiptScanner } from "@fogarr/module-expenses/client/use-receipt";
import type { ReceiptScan } from "@fogarr/module-expenses/domain/types";
import { pickPhoto, type PhotoSource, type UploadFile } from "@/core/attachments";
import { AuthorizedImage } from "@/core/components";
import { Button, Chip, Icon, Text, useTheme } from "@/ui";
import { useMoney } from "./format";

/** Líneas que enseña la confirmación antes de «…y N más» (RF-GAS-24). */
const PREVIEW_LINES = 8;

/** Foto nueva del formulario: la copia local y, si ya se subió (para leerla), su adjunto. */
export interface ReceiptPhoto {
  uri: string;
  file: UploadFile;
  attachmentId: string | null;
}

export interface ReceiptSectionProps {
  householdId: string;
  currency: string;
  /** El servidor lee tickets (RF-GAS-31); si no, solo se adjunta la foto. */
  ocrEnabled: boolean;
  online: boolean;
  /** Se pueden adjuntar fotos (cola activa y servidor con `setReceipt`). */
  canPhoto: boolean;
  scanner: ReceiptScanner;
  review: ReceiptReview;
  /** Participantes del gasto, en orden canónico: a ellos se pueden asignar las líneas. */
  participants: ReadonlyArray<{ id: string; displayName: string }>;
  selfMemberId: string;
  /** Foto nueva elegida en este formulario. */
  photo: ReceiptPhoto | null;
  /** Ticket ya guardado en el servidor que el gasto conserva (edición). */
  savedAttachmentId: string | null;
  onPick(file: UploadFile): void;
  onRemovePhoto(): void;
  /** «Leer ticket»: sube la foto si hace falta y la lee. */
  onRead(): void;
  /** «Usar estos datos»: el formulario rellena importe, fecha, categoría y descripción. */
  onUse(scan: ReceiptScan): void;
  /** «Descartar» una lectura (además de olvidarla aquí): la hecha en segundo plano se descarta también en el servidor. */
  onDiscard?(scan: ReceiptScan): void;
  /** La lectura que se enseña la hizo el servidor en segundo plano (RF-GAS-75 CA2). */
  storedScanId?: string | null;
  amountCents: number | null;
  /** Reparto «Por líneas»: la diferencia con el importe se prorratea (RF-GAS-27). */
  itemized: boolean;
  onUseLinesTotal(): void;
}

/**
 * Ticket de un gasto en la aplicación (apartado 6.2): foto con la cámara del sistema o de la
 * galería, «Leer ticket» con confirmación y desglose editable con asignación a personas. Es el
 * MISMO componente en el alta y en la edición (RF-GAS-32); las reglas son las de
 * `useReceiptScan`, `useReceiptReview` y `domain/receipt-draft`, las mismas que en la web.
 * Sin conexión la foto se queda en el formulario (se enviará con el gasto por la cola) y la
 * lectura espera a que haya red (RF-GAS-75 CA2).
 */
export function ReceiptSection(props: ReceiptSectionProps) {
  const t = useTranslations();
  const { money, date } = useMoney();
  const { colors, radii, spacing, typography } = useTheme();
  const { scanner, review, participants, currency } = props;
  const [picking, setPicking] = useState(false);
  const [denied, setDenied] = useState(false);
  const [bulk, setBulk] = useState<string[] | null>(null);

  async function choose(source: PhotoSource): Promise<void> {
    setPicking(true);
    setDenied(false);
    try {
      const picked = await pickPhoto(source);
      if (picked.status === "denied") setDenied(true);
      if (picked.status === "picked") props.onPick(picked.file);
    } finally {
      setPicking(false);
    }
  }

  const cell = {
    minHeight: MIN_TOUCH_TARGET,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: spacing.sm,
    color: colors.text,
    backgroundColor: colors.background,
    fontSize: typography.size.md,
  } as const;

  const scan = scanner.phase === "done" ? scanner.scan : null;
  const failure = scanner.phase === "failed" ? scanner.failure : null;
  const failureText = () => {
    if (!failure) return null;
    if (failure.cause === "rateLimit" && failure.retryAfterSeconds) return t("expenses.receipt.failure.rateLimitWait", { minutes: Math.max(1, Math.ceil(failure.retryAfterSeconds / 60)) });
    return t(`expenses.receipt.failure.${failure.cause}`);
  };
  const hasImage = props.photo !== null || props.savedAttachmentId !== null;
  const linesTotal = review.summary.linesTotalCents;
  const difference = props.amountCents === null ? null : props.amountCents - linesTotal;
  const assignable = participants.length > 1;
  const canRead = props.ocrEnabled && hasImage && !scanner.busy && scan === null;

  return (
    <View style={{ gap: spacing.md }} testID="receipt-section">
      {/* ---- Foto ---- */}
      {hasImage ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }} testID="receipt-image">
          {props.photo ? (
            <Image source={{ uri: props.photo.uri }} style={{ width: 72, height: 72, borderRadius: radii.md }} accessibilityLabel={t("expenses.receipt.imageAlt")} />
          ) : props.savedAttachmentId ? (
            <AuthorizedImage householdId={props.householdId} attachmentId={props.savedAttachmentId} variant="thumb" style={{ width: 72, height: 72, borderRadius: radii.md }} accessibilityLabel={t("expenses.receipt.imageAlt")} />
          ) : null}
          <View style={{ flex: 1, gap: spacing.xs }}>
            {props.photo && !props.photo.attachmentId ? <Text variant="muted">{t("expenses.app.receiptLocal")}</Text> : null}
            <Button label={t("expenses.receipt.removeImage")} variant="secondary" onPress={props.onRemovePhoto} disabled={scanner.busy} testID="receipt-remove-image" />
          </View>
        </View>
      ) : null}

      {!props.canPhoto ? (
        <Text variant="muted" testID="receipt-unavailable">
          {t("expenses.app.receiptNeedsServer")}
        </Text>
      ) : scanner.busy ? null : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          <Chip label={t(hasImage ? "expenses.app.receiptRetake" : "expenses.app.receiptTake")} onPress={() => void choose("camera")} disabled={picking} testID="receipt-camera" />
          <Chip label={t("expenses.receipt.gallery")} onPress={() => void choose("library")} disabled={picking} testID="receipt-gallery" />
        </View>
      )}
      {denied ? (
        <View style={{ gap: spacing.xs }}>
          <Text variant="danger">{t("expenses.app.receiptCameraDenied")}</Text>
          <Button label={t("expenses.app.openSettings")} variant="secondary" onPress={() => void Linking.openSettings()} />
        </View>
      ) : null}

      {/* ---- Lectura (RF-GAS-28: indicador indeterminado y cancelable) ---- */}
      {canRead ? (
        <View style={{ gap: spacing.xs }}>
          <Button label={t("expenses.app.receiptRead")} variant="secondary" onPress={props.onRead} disabled={!props.online} testID="receipt-read" />
          {!props.online ? (
            <Text variant="muted" testID="receipt-read-offline">
              {t("expenses.app.receiptReadOffline")}
            </Text>
          ) : null}
        </View>
      ) : null}
      {!props.ocrEnabled && hasImage ? <Text variant="muted">{t("expenses.app.receiptNoOcr")}</Text> : null}
      {scanner.busy ? (
        <View style={{ gap: spacing.sm }} testID="receipt-progress">
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
            <ActivityIndicator />
            <Text accessibilityLiveRegion="polite" style={{ flex: 1 }}>
              {t(scanner.phase === "uploading" ? "expenses.receipt.uploading" : "expenses.receipt.reading")}
            </Text>
          </View>
          {scanner.phase === "reading" ? <Button label={t("common.cancel")} variant="secondary" onPress={scanner.cancel} testID="receipt-cancel" /> : null}
        </View>
      ) : null}

      {failure ? (
        <View style={{ gap: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: spacing.md }} testID="receipt-failure">
          <Text variant="danger" accessibilityLiveRegion="polite">
            {failureText()}
          </Text>
          <Text variant="muted">{t(failure.cause === "offline" ? "expenses.app.receiptReadOffline" : "expenses.receipt.failure.manual")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
            {/* Reintenta la lectura del MISMO adjunto, sin volver a subir la foto (RF-GAS-28 CA1). */}
            {!failure.upload && failure.cause !== "notConfigured" && failure.cause !== "image" ? (
              <Chip label={t("common.retry")} onPress={() => void scanner.retry()} testID="receipt-retry" />
            ) : null}
            <Chip label={t("expenses.app.receiptManual")} onPress={scanner.reset} testID="receipt-manual" />
          </View>
        </View>
      ) : null}

      {/* ---- Confirmación: nada se rellena hasta que el usuario lo acepta (RF-GAS-24) ---- */}
      {scan && scan.status === "EMPTY" ? (
        <View style={{ gap: spacing.sm }} testID="receipt-empty">
          <Text>{t("expenses.receipt.empty")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
            <Chip label={t("common.retry")} onPress={() => void scanner.retry()} />
            <Chip label={t("expenses.app.receiptManual")} onPress={scanner.reset} />
          </View>
        </View>
      ) : null}
      {scan && scan.status !== "EMPTY" ? (
        <View style={{ gap: spacing.sm, borderWidth: 1, borderColor: colors.primary, borderRadius: radii.md, padding: spacing.md }} testID="receipt-detected">
          <Text variant="heading">{t("expenses.receipt.detected")}</Text>
          {props.storedScanId && scan.id === props.storedScanId ? (
            <Text variant="muted" testID="receipt-stored-hint">
              {t("expenses.receipt.reviewHint")}
            </Text>
          ) : null}
          {scan.status === "PARTIAL" ? <Text variant="danger">{t("expenses.receipt.partial")}</Text> : null}
          {scan.store ? <Text>{`${t("expenses.receipt.store")}: ${scan.store}`}</Text> : null}
          {scan.date ? <Text>{`${t("expenses.form.date")}: ${date(scan.date)}`}</Text> : null}
          <Text>{t("expenses.receipt.products", { count: scan.lines.length })}</Text>
          {scan.lines.slice(0, PREVIEW_LINES).map((line, index) => (
            <View key={index} style={{ flexDirection: "row", justifyContent: "space-between", gap: spacing.md }}>
              <Text style={{ flex: 1 }} numberOfLines={2}>
                {line.description || "—"}
              </Text>
              <Text style={{ fontVariant: ["tabular-nums"] }}>{money(line.totalCents, currency)}</Text>
            </View>
          ))}
          {scan.lines.length > PREVIEW_LINES ? <Text variant="muted">{t("expenses.receipt.more", { count: scan.lines.length - PREVIEW_LINES })}</Text> : null}
          <Text style={{ fontVariant: ["tabular-nums"] }}>{`${t("expenses.receipt.ticketTotal")}: ${money(scan.totalCents, currency)}`}</Text>
          <Text style={{ fontVariant: ["tabular-nums"] }}>{`${t("expenses.receipt.linesTotal")}: ${money(scan.linesTotalCents, currency)}`}</Text>
          <Button
            label={t("expenses.receipt.use")}
            onPress={() => {
              props.onUse(scan);
              scanner.reset();
            }}
            testID="receipt-use"
          />
          <Button
            label={t("expenses.receipt.discard")}
            variant="secondary"
            onPress={() => {
              props.onDiscard?.(scan);
              scanner.reset();
            }}
            testID="receipt-discard"
          />
        </View>
      ) : null}

      {/* ---- Desglose editable (RF-GAS-25) y asignación a personas (RF-GAS-26) ---- */}
      <Text variant="muted">{t("expenses.receipt.lines")}</Text>
      {review.lines.length === 0 ? <Text variant="muted">{t("expenses.receipt.noLines")}</Text> : null}
      <View style={{ gap: spacing.md }} testID="receipt-lines">
        {review.lines.map((line, index) => {
          const n = index + 1;
          const invalid = review.summary.invalidKeys.includes(line.key);
          const selected = review.selected.includes(line.key);
          return (
            <View
              key={line.key}
              style={{ gap: spacing.sm, borderWidth: 1, borderColor: invalid ? colors.danger : colors.border, borderRadius: radii.md, padding: spacing.sm }}
              testID={`receipt-line-${index}`}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                {assignable ? (
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={t("expenses.receipt.selectLine", { n })}
                    onPress={() => review.toggleSelected(line.key)}
                    style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET, alignItems: "center", justifyContent: "center" }}
                    testID={`receipt-select-${index}`}
                  >
                    <View
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: radii.sm,
                        borderWidth: 2,
                        borderColor: selected ? colors.primary : colors.border,
                        backgroundColor: selected ? colors.primary : "transparent",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {selected ? <Icon name="Check" color={colors.onPrimary} size={14} /> : null}
                    </View>
                  </Pressable>
                ) : null}
                <TextInput
                  accessibilityLabel={t("expenses.receipt.field.description", { n })}
                  value={line.description}
                  maxLength={200}
                  onChangeText={(text) => review.setField(line.key, "description", text)}
                  placeholderTextColor={colors.textMuted}
                  style={[cell, { flex: 1 }]}
                  testID={`receipt-line-description-${index}`}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("expenses.receipt.removeLine", { n })}
                  onPress={() => review.remove(line.key)}
                  style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET, alignItems: "center", justifyContent: "center" }}
                >
                  <Icon name="X" color={colors.textMuted} size={18} />
                </Pressable>
              </View>
              <View style={{ flexDirection: "row", gap: spacing.sm }}>
                <TextInput
                  accessibilityLabel={t("expenses.receipt.field.quantity", { n })}
                  value={line.quantity}
                  keyboardType="decimal-pad"
                  onChangeText={(text) => review.setField(line.key, "quantity", text)}
                  style={[cell, { width: 64, textAlign: "right" }]}
                  testID={`receipt-line-quantity-${index}`}
                />
                <TextInput
                  accessibilityLabel={t("expenses.receipt.field.unitPrice", { n })}
                  value={line.unitPrice}
                  keyboardType="numbers-and-punctuation"
                  onChangeText={(text) => review.setField(line.key, "unitPrice", text)}
                  style={[cell, { flex: 1, textAlign: "right" }]}
                  testID={`receipt-line-price-${index}`}
                />
                <TextInput
                  accessibilityLabel={t("expenses.receipt.field.total", { n })}
                  value={line.total}
                  keyboardType="numbers-and-punctuation"
                  onChangeText={(text) => review.setField(line.key, "total", text)}
                  style={[cell, { flex: 1, textAlign: "right", fontWeight: "600" }]}
                  testID={`receipt-line-total-${index}`}
                />
              </View>
              {assignable ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.xs }} accessibilityLabel={t("expenses.receipt.assignees", { n })}>
                  {participants.map((member) => (
                    <Chip
                      key={member.id}
                      label={member.displayName}
                      selected={line.assignees.includes(member.id)}
                      onPress={() => review.toggleAssignee(line.key, member.id)}
                      testID={`receipt-assign-${index}-${member.id}`}
                    />
                  ))}
                  {line.assignees.length === 0 ? <Text variant="muted">{t("expenses.receipt.common")}</Text> : null}
                </View>
              ) : null}
            </View>
          );
        })}
      </View>

      {/* Selección múltiple: «Solo yo», «Todos» y «Asignar a…» de una vez (RF-GAS-26 CA5). */}
      {assignable && review.selected.length > 0 ? (
        <View style={{ gap: spacing.sm, borderWidth: 1, borderColor: colors.primary, borderRadius: radii.md, padding: spacing.md }} testID="receipt-bulk">
          <Text>{t("expenses.receipt.selectedCount", { count: review.selected.length })}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
            {participants.some((member) => member.id === props.selfMemberId) ? (
              <Chip label={t("expenses.receipt.onlyMe")} onPress={() => review.assignSelected([props.selfMemberId])} testID="receipt-bulk-me" />
            ) : null}
            <Chip label={t("expenses.receipt.everyone")} onPress={() => review.assignSelected([])} testID="receipt-bulk-all" />
            <Chip label={t("expenses.receipt.assignChoose")} selected={bulk !== null} onPress={() => setBulk(bulk === null ? [] : null)} testID="receipt-bulk-choose" />
          </View>
          {bulk !== null ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
              {participants.map((member) => (
                <Chip
                  key={member.id}
                  label={member.displayName}
                  selected={bulk.includes(member.id)}
                  onPress={() => setBulk(bulk.includes(member.id) ? bulk.filter((id) => id !== member.id) : [...bulk, member.id])}
                />
              ))}
              <Button
                label={t("expenses.receipt.assignApply")}
                disabled={bulk.length === 0}
                onPress={() => {
                  review.assignSelected(bulk);
                  setBulk(null);
                }}
                testID="receipt-bulk-apply"
              />
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
        <Chip label={t("expenses.receipt.addLine")} onPress={review.addLine} testID="receipt-add-line" />
        <Chip label={t("expenses.receipt.addDiscount")} onPress={() => review.addDiscount(t("expenses.receipt.discountName"))} testID="receipt-add-discount" />
        {assignable && review.lines.length > 1 ? (
          <Chip
            label={t(review.selected.length === review.lines.length ? "expenses.receipt.selectNone" : "expenses.receipt.selectAll")}
            onPress={() => review.selectAll(review.selected.length !== review.lines.length)}
          />
        ) : null}
        {review.lines.length > 0 ? <Chip label={t("expenses.receipt.clear")} onPress={review.clear} testID="receipt-clear" /> : null}
      </View>

      {review.summary.invalidKeys.length > 0 ? (
        <Text variant="danger" accessibilityLiveRegion="polite" testID="receipt-invalid">
          {t("expenses.receipt.invalid")}
        </Text>
      ) : null}

      {/* Los dos valores a la vista: nunca se infla el importe en silencio (RF-GAS-27 CA1). */}
      {review.lines.length > 0 ? (
        <View style={{ gap: spacing.xs }} testID="receipt-footer">
          <Text style={{ fontVariant: ["tabular-nums"] }} accessibilityLiveRegion="polite">
            {difference === null
              ? t("expenses.receipt.footerLines", { lines: money(linesTotal, currency) })
              : t("expenses.receipt.footer", { lines: money(linesTotal, currency), amount: money(props.amountCents ?? 0, currency), difference: money(difference, currency) })}
          </Text>
          {difference !== null && difference !== 0 ? (
            <>
              {props.itemized ? <Text variant="muted">{t("expenses.receipt.prorated")}</Text> : null}
              {linesTotal > 0 ? <Chip label={t("expenses.receipt.useSum")} onPress={props.onUseLinesTotal} testID="receipt-use-sum" /> : null}
            </>
          ) : null}
        </View>
      ) : null}
      {review.lines.some((line) => line.assignees.some((id) => !participants.some((member) => member.id === id))) ? (
        <Text variant="danger">{t("expenses.receipt.strayAssignee")}</Text>
      ) : null}
    </View>
  );
}
