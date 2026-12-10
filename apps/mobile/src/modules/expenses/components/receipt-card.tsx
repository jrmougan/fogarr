import { useState } from "react";
import { Image, Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useServerSupports } from "@fogarr/core/client";
import { expensesContract } from "@fogarr/module-expenses/contract";
import { useOcrStatus } from "@fogarr/module-expenses/client/use-receipt";
import type { Expense } from "@fogarr/module-expenses/domain/types";
import { pickPhoto, type PhotoSource } from "@/core/attachments";
import { AuthorizedImage } from "@/core/components";
import { Button, Card, Chip, Text, useTheme } from "@/ui";
import { usePendingReceipts, useReceiptAttach } from "../data/hooks";
import { useMoney } from "./format";

/**
 * Ticket en el detalle de un gasto (RF-GAS-06, RF-GAS-33): la miniatura (toca para verla
 * entera), la foto LOCAL mientras sigue en la cola («Ticket pendiente de enviar»), el desglose
 * con a quién va cada línea y, para quien puede editar el gasto, hacer o cambiar la foto (por
 * la cola, también sin conexión) y «Leer ticket» (con conexión: abre la edición y lo lee).
 */
export function ReceiptCard({
  householdId,
  expense,
  canEdit,
  editableInApp,
  online,
  memberName,
}: {
  householdId: string;
  expense: Expense;
  canEdit: boolean;
  editableInApp: boolean;
  online: boolean;
  memberName(memberId: string): string;
}) {
  const t = useTranslations();
  const router = useRouter();
  const { money } = useMoney();
  const { radii, spacing } = useTheme();
  const pending = usePendingReceipts(householdId).get(expense.id) ?? null;
  const attach = useReceiptAttach(householdId);
  const ocr = useOcrStatus(householdId);
  const supported = useServerSupports(expensesContract.expenses.setReceipt);
  const [problem, setProblem] = useState<"denied" | "failed" | null>(null);
  const [busy, setBusy] = useState(false);
  const lines = expense.receiptLines ?? [];
  const attachmentId = expense.receiptAttachmentId ?? null;
  const canPhoto = canEdit && supported && attach.available;
  const canRead = canEdit && editableInApp && attachmentId !== null && pending === null && ocr.data?.enabled === true;

  async function choose(source: PhotoSource): Promise<void> {
    setBusy(true);
    setProblem(null);
    try {
      const picked = await pickPhoto(source);
      if (picked.status === "denied") setProblem("denied");
      if (picked.status === "picked") await attach.attach(expense, picked.file);
    } catch {
      setProblem("failed");
    } finally {
      setBusy(false);
    }
  }

  if (!attachmentId && !pending && lines.length === 0 && !canPhoto) return null;
  return (
    <Card title={t("expenses.receipt.title")}>
      {pending?.localUri ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }} testID="receipt-pending">
          <Image source={{ uri: pending.localUri }} style={{ width: 96, height: 96, borderRadius: radii.md }} accessibilityLabel={t("expenses.receipt.imageAlt")} />
          <View style={{ flex: 1, gap: spacing.xs }}>
            <Text variant={pending.failed ? "danger" : "muted"}>{t(pending.failed ? "expenses.app.receiptPendingFailed" : "expenses.app.receiptPending")}</Text>
            {pending.failed ? <Button label={t("expenses.app.openPending")} variant="secondary" onPress={() => router.push("/pending")} /> : null}
          </View>
        </View>
      ) : attachmentId ? (
        <Pressable
          accessibilityRole="imagebutton"
          accessibilityLabel={t("expenses.app.receiptOpen")}
          onPress={() => router.push(`/h/${householdId}/expenses/${expense.id}/receipt`)}
          testID="receipt-thumb"
        >
          <AuthorizedImage householdId={householdId} attachmentId={attachmentId} variant="thumb" style={{ width: 96, height: 96, borderRadius: radii.md }} accessibilityLabel={t("expenses.receipt.imageAlt")} />
        </Pressable>
      ) : (
        <Text variant="muted">{t("expenses.app.receiptNone")}</Text>
      )}

      {lines.length > 0 ? (
        <View style={{ gap: spacing.xs }} testID="receipt-detail-lines">
          <Text variant="muted">{t("expenses.receipt.lines")}</Text>
          {lines.map((line) => (
            <View key={line.id} style={{ flexDirection: "row", gap: spacing.md }}>
              <View style={{ flex: 1 }}>
                <Text numberOfLines={2}>{line.description || "—"}</Text>
                <Text variant="muted" numberOfLines={1}>
                  {`${line.quantity} × ${money(line.unitPriceCents, expense.currency)} · ${
                    line.assigneeMemberIds.length === 0 ? t("expenses.receipt.common") : t("expenses.receipt.onlyFor", { names: line.assigneeMemberIds.map(memberName).join(", ") })
                  }`}
                </Text>
              </View>
              <Text style={{ fontVariant: ["tabular-nums"] }}>{money(line.totalCents, expense.currency)}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {canPhoto ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          <Chip label={t(attachmentId || pending ? "expenses.app.receiptRetake" : "expenses.app.receiptTake")} onPress={() => void choose("camera")} disabled={busy} testID="receipt-detail-camera" />
          <Chip label={t("expenses.receipt.gallery")} onPress={() => void choose("library")} disabled={busy} testID="receipt-detail-gallery" />
        </View>
      ) : null}
      {canPhoto && !online ? <Text variant="muted">{t("expenses.app.receiptQueued")}</Text> : null}
      {problem === "denied" ? <Text variant="danger">{t("expenses.app.receiptCameraDenied")}</Text> : null}
      {problem === "failed" ? <Text variant="danger">{t("expenses.app.receiptQueueFailed")}</Text> : null}
      {canRead ? (
        <View style={{ gap: spacing.xs }}>
          <Button
            label={t("expenses.app.receiptRead")}
            variant="secondary"
            disabled={!online}
            onPress={() => router.push(`/h/${householdId}/expenses/${expense.id}/edit?read=1`)}
            testID="receipt-detail-read"
          />
          {!online ? <Text variant="muted">{t("expenses.app.receiptReadOffline")}</Text> : null}
        </View>
      ) : null}
    </Card>
  );
}
