import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useExpense, useRemoveExpense } from "@fogarr/module-expenses/client/use-expenses";
import { groupLinesByAssignees } from "@fogarr/module-expenses/domain/receipt";
import { formatQuantityInput } from "@fogarr/module-expenses/domain/receipt-draft";
import { ActivityTimeline, ExpenseDocumentsNotice } from "@/core/components";
import { failureText } from "@/core/api";
import { attachmentUrl } from "@/core/attachments";
import { can, type HouseholdView, type WebRegistry } from "@/core/household";
import { Button, Card, ConfirmDialog } from "@/ui";
import { ColorDot } from "../components/color-dot";
import { ExpenseAllocationRow } from "../components/expense-allocation";
import { ExpensePaymentState } from "../components/expense-payments";
import { GuardianCharges } from "../components/guardian-charges";
import { OriginValue, useOriginTitle } from "../components/origin-value";
import { DuplicateNotice, PurchaseDetails } from "../components/purchase-fields";
import { SettledBalanceNotice } from "../components/settled-balance-notice";
import { SettlingNotice } from "../components/settling-notice";
import { ShareExpense, SharedNotice, type SharedExpense } from "../components/share-expense";
import { useMoney } from "../components/use-money";
import { useRecurrenceLabel } from "../components/use-recurrence-label";

/**
 * Detalle de un gasto (RF-GAS-06): importe, fecha, categoría, quién pagó, la parte de cada
 * uno, etiquetas, notas y el ticket (imagen y desglose con a quién está asignada cada línea
 * y el resumen «Común / Solo X»), con «Editar» y «Eliminar» según los permisos (que solo
 * ocultan los botones: decide el servidor).
 */
export function ExpenseDetailPage({ household, registry, expenseId, onRemoved }: { household: HouseholdView; registry: WebRegistry; expenseId: string; onRemoved(): void }) {
  const t = useTranslations();
  const { money, date, decimal } = useMoney();
  const ruleLabel = useRecurrenceLabel();
  const expense = useExpense(household.id, expenseId);
  const members = useMembers(household.id, { includeInactive: true });
  const categories = useCategories(household.id);
  const remove = useRemoveExpense();
  const allocatedTo = useOriginTitle(household.id, expense.data?.allocation);
  const [confirming, setConfirming] = useState(false);
  const navigate = useNavigate();
  // El gasto ya no está en este hogar (RF-GAS-08): se dice dónde está en vez de «no existe».
  const [shared, setShared] = useState<(SharedExpense & { from: string }) | null>(null);
  const params = { householdId: household.id };

  const back = (
    <Link to="/h/$householdId/expenses" params={params} className="flex min-h-11 items-center self-start text-sm text-muted hover:underline">
      ← {t("expenses.detail.back")}
    </Link>
  );
  // La ruta es la misma al abrirlo allí: el aviso es solo del gasto que se pasó.
  if (shared?.from === expenseId) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <SharedNotice shared={shared} />
      </div>
    );
  }
  if (expense.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  if (expense.isError || !expense.data) {
    return (
      <div className="flex flex-col gap-4" data-testid="expense-missing">
        {back}
        <Card>
          <p role="alert" className="text-sm text-muted">
            {t("expenses.detail.notFound")}
          </p>
        </Card>
      </div>
    );
  }

  const data = expense.data;
  const name = (memberId: string) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? t("expenses.detail.unknownMember");
  const category = categories.data?.items.find((item) => item.id === data.categoryId);
  const own = data.createdByMemberId === household.member.id;
  const active = household.status === "ACTIVE";
  const canEdit = active && can(household, own ? "expenses.expense.updateOwn" : "expenses.expense.update");
  const canRemove = active && can(household, own ? "expenses.expense.deleteOwn" : "expenses.expense.delete");
  // Ticket: desglose en el orden del ticket y su resumen por a quién va cada línea.
  const lines = data.receiptLines ?? [];
  const order = members.data?.items.map((member) => member.id) ?? [];
  const groups = groupLinesByAssignees(lines, order);
  const linesTotal = lines.reduce((sum, line) => sum + line.totalCents, 0);
  const payments = data.payments ?? [];
  const people = (members.data?.items ?? []).map((member) => ({ memberId: member.id, displayName: member.displayName, status: member.status === "ACTIVE" ? "ACTIVE" : "FORMER" }));
  // Un tutor puede pagar sin tener parte propia: su fila va aparte.
  const paymentOf = (memberId: string) => payments.find((payment) => payment.memberId === memberId);
  const withoutSplit = payments.filter((payment) => !data.splits.some((split) => split.memberId === payment.memberId));
  const names = (memberIds: readonly string[]) => memberIds.map(name).join(", ");

  return (
    <div className="flex flex-col gap-4" data-testid="expense-detail">
      {back}
      <SettlingNotice household={household} />
      {data.possibleDuplicateId ? <DuplicateNotice householdId={household.id} expenseId={data.possibleDuplicateId} /> : null}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold break-words">{data.description}</h1>
          <p className="text-sm text-muted">{date(data.date)}</p>
        </div>
        <p className="text-2xl font-bold tabular-nums" data-testid="expense-amount">
          {money(data.amountCents, data.currency)}
        </p>
      </header>

      <Card>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted">{t("expenses.form.category")}</dt>
          <dd className="flex items-center gap-2">
            {category ? (
              <>
                <span aria-hidden="true">{category.emoji}</span>
                {category.name}
                <ColorDot color={category.hex} />
              </>
            ) : (
              "—"
            )}
          </dd>
          <dt className="text-muted">{t("expenses.form.paidBy")}</dt>
          <dd data-testid="expense-payer">{name(data.paidByMemberId)}</dd>
          {data.createdByMemberId && data.createdByMemberId !== data.paidByMemberId ? (
            <>
              <dt className="text-muted">{t("expenses.detail.createdBy")}</dt>
              <dd>{name(data.createdByMemberId)}</dd>
            </>
          ) : null}
          {data.origin ? (
            <>
              <dt className="text-muted">{t("expenses.detail.origin")}</dt>
              <dd data-testid="expense-origin">
                <OriginValue householdId={household.id} origin={data.origin} />
              </dd>
            </>
          ) : null}
          {data.tags.length > 0 ? (
            <>
              <dt className="text-muted">{t("expenses.form.tags")}</dt>
              <dd className="flex flex-wrap gap-3">
                {data.tags.map((tag) => (
                  <span key={tag.id} className="inline-flex items-center gap-1">
                    <ColorDot color={tag.color} size={10} />
                    {tag.name}
                  </span>
                ))}
              </dd>
            </>
          ) : null}
          {data.recurrence ? (
            <>
              <dt className="text-muted">{t("expenses.detail.recurrence")}</dt>
              <dd className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="expense-recurrence">
                <span>
                  {data.recurrence.awaitsImport && data.recurrence.status !== "ENDED"
                    ? t("expenses.detail.recurrenceFromKillbill", { rule: ruleLabel(data.recurrence.unit, data.recurrence.every) })
                    : data.recurrence.status === "ACTIVE"
                      ? t("expenses.detail.recurrenceNext", { rule: ruleLabel(data.recurrence.unit, data.recurrence.every), date: date(data.recurrence.nextRunDate) })
                      : data.recurrence.status === "PAUSED"
                        ? t("expenses.detail.recurrencePaused")
                        : t("expenses.detail.recurrenceEnded")}
                </span>
                {can(household, "expenses.recurring.read") ? (
                  <Link to="/h/$householdId/expenses/recurring" params={params} className="text-primary hover:underline">
                    {t("expenses.detail.seeSeries")}
                  </Link>
                ) : null}
                {(data.recurrence.status === "ACTIVE" || data.recurrence.status === "PAUSED") && household.status === "ACTIVE" && can(household, "expenses.recurring.manage") ? (
                  <Link
                    to="/h/$householdId/expenses/recurring/$seriesId/edit"
                    params={{ householdId: household.id, seriesId: data.recurrence.seriesId }}
                    className="text-primary hover:underline"
                    data-testid="expense-edit-series"
                  >
                    {t("expenses.detail.editSeries")}
                  </Link>
                ) : null}
                {(data.recurrence.status === "ACTIVE" || data.recurrence.status === "PAUSED") &&
                !data.recurrence.awaitsImport &&
                household.status === "ACTIVE" &&
                can(household, "expenses.recurring.manage") &&
                can(household, "expenses.expense.create") ? (
                  <Link
                    to="/h/$householdId/expenses/recurring/$seriesId/recreate"
                    params={{ householdId: household.id, seriesId: data.recurrence.seriesId }}
                    className="text-primary hover:underline"
                    data-testid="expense-recreate-series"
                  >
                    {t("expenses.detail.recreateSeries")}
                  </Link>
                ) : null}
              </dd>
            </>
          ) : null}
          {data.notes ? (
            <>
              <dt className="text-muted">{t("expenses.form.notes")}</dt>
              <dd className="break-words whitespace-pre-wrap">{data.notes}</dd>
            </>
          ) : null}
        </dl>
        <ExpenseAllocationRow household={household} registry={registry} expense={data} canEdit={canEdit} />
        {data.origin && (canEdit || canRemove) ? (
          <p className="text-sm text-muted" data-testid="expense-origin-note">
            {t("expenses.detail.originNote")}
          </p>
        ) : null}
        {data.allocation && (canEdit || canRemove) ? (
          <p className="text-sm text-muted" data-testid="expense-allocation-note">
            {t("expenses.allocation.note")}
          </p>
        ) : null}
      </Card>

      <Card title={t("expenses.detail.split")}>
        <p className="text-sm text-muted">{data.splitSummary}</p>
        <ul className="flex flex-col gap-1" data-testid="expense-splits">
          {data.splits.map((split) => {
            const payment = paymentOf(split.memberId);
            return (
              <li key={split.memberId} className="flex flex-wrap items-center justify-between gap-x-3 text-sm" data-member={name(split.memberId)}>
                <span>{name(split.memberId)}</span>
                <span className="tabular-nums">{money(split.amountCents, data.currency)}</span>
                {split.chargedTo ? <GuardianCharges charges={split.chargedTo} currency={data.currency} name={name} /> : null}
                {payment ? <ExpensePaymentState household={household} expense={data} payment={payment} people={people} /> : null}
              </li>
            );
          })}
          {withoutSplit.map((payment) => (
            <li key={payment.memberId} className="flex flex-wrap items-center justify-between gap-x-3 text-sm" data-member={name(payment.memberId)}>
              <span>{name(payment.memberId)}</span>
              <ExpensePaymentState household={household} expense={data} payment={payment} people={people} />
            </li>
          ))}
        </ul>
      </Card>

      {data.receiptAttachmentId || lines.length > 0 ? (
        <Card title={t("expenses.receipt.title")}>
          <div className="flex flex-col gap-3" data-testid="expense-receipt">
            {/* Lectura hecha en segundo plano, pendiente de revisar (RF-GAS-75 CA2): solo la ve quien hizo la foto. */}
            {data.pendingReceiptReview && canEdit ? (
              <Link to="/h/$householdId/expenses/$expenseId/review" params={{ ...params, expenseId: data.id }} className="flex min-h-11 items-center self-start font-medium text-primary hover:underline" data-testid="expense-receipt-review">
                {t("expenses.receipt.reviewReady")}
              </Link>
            ) : null}
            {data.receiptAttachmentId ? (
              // La imagen sale de la ruta autenticada del núcleo, del mismo origen (RF-GAS-06 CA2).
              <a href={attachmentUrl(household.id, data.receiptAttachmentId)} target="_blank" rel="noreferrer" className="self-start" data-testid="expense-receipt-image">
                <img src={attachmentUrl(household.id, data.receiptAttachmentId, "thumb")} alt={t("expenses.receipt.imageAlt")} className="max-h-48 rounded-card border border-border object-contain" />
              </a>
            ) : null}
            {lines.length > 0 ? (
              <>
                <ul className="flex flex-col gap-2" data-testid="expense-receipt-lines">
                  {lines.map((line) => (
                    <li key={line.id} className="flex flex-col text-sm" data-line={line.description}>
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 break-words">
                          {line.description || "—"}
                          {line.quantity !== "1" ? <span className="text-muted"> · {formatQuantityInput(line.quantity, decimal)} × {money(line.unitPriceCents, data.currency)}</span> : null}
                        </span>
                        <span className="tabular-nums">{money(line.totalCents, data.currency)}</span>
                      </span>
                      <span className="text-xs text-muted" data-testid="expense-receipt-assignees">
                        {line.assigneeMemberIds.length === 0 ? t("expenses.receipt.common") : t("expenses.receipt.onlyFor", { names: names(line.assigneeMemberIds) })}
                      </span>
                    </li>
                  ))}
                </ul>
                <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-border pt-2 text-sm" data-testid="expense-receipt-summary">
                  {groups.map((group) => (
                    <div key={group.memberIds.join("+") || "common"} className="contents">
                      <dt>{group.memberIds.length === 0 ? t("expenses.receipt.common") : t("expenses.receipt.onlyFor", { names: names(group.memberIds) })}</dt>
                      <dd className="text-right tabular-nums">{money(group.totalCents, data.currency)}</dd>
                    </div>
                  ))}
                </dl>
                <p className="text-sm text-muted tabular-nums" data-testid="expense-receipt-totals">
                  {t("expenses.receipt.footer", { lines: money(linesTotal, data.currency), amount: money(data.amountCents, data.currency), difference: money(data.amountCents - linesTotal, data.currency) })}
                </p>
                {data.splitStrategy === "ITEMIZED" && data.amountCents !== linesTotal ? <p className="text-sm text-muted">{t("expenses.receipt.prorated")}</p> : null}
              </>
            ) : null}
            {/* Solo llega a los administradores (RF-GAS-30 CA1). */}
            {data.receiptScan?.provider ? (
              <p className="text-xs text-muted" data-testid="expense-receipt-scan">
                {t("expenses.receipt.readWith", { provider: data.receiptScan.provider, model: data.receiptScan.model ?? "—" })}
              </p>
            ) : null}
          </div>
        </Card>
      ) : null}

      {data.purchase ? <PurchaseDetails purchase={data.purchase} /> : null}

      <ActivityTimeline household={household} entity={{ moduleId: "expenses", entityType: "expense", entityId: data.id }} />

      {canEdit || canRemove ? (
        <div className="flex flex-wrap justify-end gap-3">
          {canRemove ? (
            <Button variant="secondary" onClick={() => setConfirming(true)} data-testid="expense-delete">
              {t("expenses.detail.delete")}
            </Button>
          ) : null}
          {canEdit && household.type === "PERSONAL" ? (
            <ShareExpense
              householdId={household.id}
              expense={data}
              refetch={expense.refetch}
              onShared={(result) => {
                // Con algo que contar se queda aquí con el enlace; si no, se abre en su hogar nuevo.
                if (result.already || result.discardedTags.length > 0) setShared({ ...result, from: expenseId });
                else void navigate({ to: "/h/$householdId/expenses/$expenseId", params: { householdId: result.householdId, expenseId: result.expenseId } });
              }}
            />
          ) : null}
          {canEdit ? (
            <Button asChild>
              <Link to="/h/$householdId/expenses/$expenseId/edit" params={{ ...params, expenseId: data.id }} data-testid="expense-edit">
                {t("expenses.detail.edit")}
              </Link>
            </Button>
          ) : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={confirming}
        title={t("expenses.detail.deleteTitle")}
        confirmLabel={t("expenses.detail.delete")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => {
          setConfirming(false);
          remove.reset();
        }}
        onConfirm={() => remove.mutate({ householdId: household.id, expenseId: data.id }, { onSuccess: onRemoved })}
      >
        <p>{t("expenses.detail.deleteBody", { description: data.description })}</p>
        {data.origin ? <p data-testid="expense-origin-delete-note">{t("expenses.detail.originDeleteNote")}</p> : null}
        {data.allocation ? <p data-testid="expense-allocation-delete-note">{t("expenses.allocation.deleteNote", { title: allocatedTo })}</p> : null}
        {data.affectsSettledBalance ? <SettledBalanceNotice action="delete" /> : null}
        {payments.some((payment) => payment.pendingCents > 0) ? <p data-testid="expense-pending-payment-note">{t("expenses.detail.deletePendingPayment")}</p> : null}
        <ExpenseDocumentsNotice count={data.documentCount} />
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {failureText(remove.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
