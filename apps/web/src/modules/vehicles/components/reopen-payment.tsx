import { useState } from "react";
import { useTranslations } from "use-intl";
import { ExpenseDocumentsNotice } from "@/core/components";
import { Button, ConfirmDialog } from "@/ui";
import { ErrorNote } from "./shared";

/** «Volver a pendiente» algo pagado, con su confirmación: se pierde el coste. */
export function ReopenPayment({ title, documentCount, pending, error, onReopen }: { title: string; documentCount?: number | undefined; pending: boolean; error: unknown; onReopen(close: () => void): void }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} data-testid="payment-reopen">
        {t("vehicles.payment.reopen")}
      </Button>
      <ConfirmDialog open={open} title={title} confirmLabel={t("vehicles.payment.reopen")} cancelLabel={t("common.cancel")} danger pending={pending} onConfirm={() => onReopen(() => setOpen(false))} onCancel={() => setOpen(false)}>
        <p>{t("vehicles.payment.reopenBody")}</p>
        <ExpenseDocumentsNotice count={documentCount} />
        <ErrorNote error={error} />
      </ConfirmDialog>
    </>
  );
}
