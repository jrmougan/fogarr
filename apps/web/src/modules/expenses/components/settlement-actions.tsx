import { useState } from "react";
import { useTranslations } from "use-intl";
import { isSettlementConflict, useSettlementActions } from "@fogarr/module-expenses/client/use-settlements";
import type { Settlement } from "@fogarr/module-expenses/domain/types";
import { failureText } from "@/core/api";
import { Button, ConfirmDialog, TextField } from "@/ui";
import { isProposed } from "./settlement-row";

type Asking = "reject" | "cancel" | "void" | null;

/**
 * Acciones sobre una liquidación, según lo que la API dice que puedo hacer (`can`):
 * confirmar o rechazar (con motivo opcional) una pendiente, cancelarla o anular una
 * confirmada. Rechazar, cancelar y anular piden confirmación. `only` limita los botones
 * (el widget y la lista de pendientes enseñan solo confirmar y rechazar).
 *
 * Confirmar y rechazar envían la versión que se está viendo (RF-GAS-38 CA5): «Confirmar», la
 * de la liquidación pintada al pulsar; «Rechazar», la que había al abrir la pregunta. Si el
 * pago cambió entretanto, el servidor responde 409 `SETTLEMENT_CONFLICT`, el hook vuelve a
 * leerlo y el aviso pide revisarlo antes de repetir.
 */
export function SettlementActions({ householdId, settlement, only, onEdit }: { householdId: string; settlement: Settlement; only?: ReadonlyArray<"confirm" | "reject" | "cancel" | "void" | "update">; onEdit?(): void }) {
  const t = useTranslations();
  const actions = useSettlementActions();
  const [asking, setAsking] = useState<Asking>(null);
  const [reason, setReason] = useState("");
  const [askedVersion, setAskedVersion] = useState(settlement.updatedAt);
  // Aviso de conflicto de un rechazo: la pregunta se cierra para que se vea el pago al día.
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const shows = (action: "confirm" | "reject" | "cancel" | "void" | "update") => settlement.can[action] && (only === undefined || only.includes(action));
  const input = { householdId, settlementId: settlement.id };
  const asked = asking ? actions[asking] : null;
  const busy = actions.confirm.isPending || actions.reject.isPending || actions.cancel.isPending || actions.void.isPending;

  function close(): void {
    asked?.reset();
    setAsking(null);
    setReason("");
  }
  function confirmAsked(): void {
    if (asking === "reject") {
      actions.reject.mutate(
        { ...input, reason: reason.trim() || null, expectedUpdatedAt: askedVersion },
        {
          onSuccess: close,
          onError: (error) => {
            if (!isSettlementConflict(error)) return;
            close();
            setStaleNotice(failureText(error, t));
          },
        },
      );
    }
    else if (asking === "cancel") actions.cancel.mutate(input, { onSuccess: close });
    else if (asking === "void") actions.void.mutate(input, { onSuccess: close });
  }

  if (!(["confirm", "reject", "cancel", "void", "update"] as const).some(shows)) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="settlement-actions">
      <div className="flex flex-wrap justify-end gap-2">
        {shows("update") && onEdit ? (
          <Button variant="secondary" onClick={onEdit}>
            {t("expenses.settlements.edit")}
          </Button>
        ) : null}
        {shows("cancel") ? (
          <Button variant="secondary" disabled={busy} onClick={() => setAsking("cancel")}>
            {t("expenses.settlements.cancel")}
          </Button>
        ) : null}
        {shows("void") ? (
          <Button variant="secondary" disabled={busy} onClick={() => setAsking("void")}>
            {t("expenses.settlements.void")}
          </Button>
        ) : null}
        {shows("reject") ? (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              // Un error anterior de «Confirmar» no debe quedar junto al aviso del rechazo.
              actions.confirm.reset();
              setStaleNotice(null);
              setAskedVersion(settlement.updatedAt);
              setAsking("reject");
            }}
          >
            {t("expenses.settlements.reject")}
          </Button>
        ) : null}
        {shows("confirm") ? (
          <Button
            disabled={busy}
            onClick={() => {
              setStaleNotice(null);
              actions.confirm.mutate({ ...input, expectedUpdatedAt: settlement.updatedAt });
            }}
          >
            {t("expenses.settlements.confirm")}
          </Button>
        ) : null}
      </div>
      {actions.confirm.isError ? (
        <p role="alert" className="text-sm text-danger" data-testid="settlement-action-error">
          {failureText(actions.confirm.error, t)}
        </p>
      ) : null}
      {staleNotice ? (
        <p role="alert" className="text-sm text-danger" data-testid="settlement-action-error">
          {staleNotice}
        </p>
      ) : null}
      {asking ? (
        <ConfirmDialog
          open
          title={t(`expenses.settlements.ask.${asking}.title`)}
          confirmLabel={t(`expenses.settlements.${asking}`)}
          cancelLabel={t("common.cancel")}
          danger
          pending={asked?.isPending ?? false}
          onCancel={close}
          onConfirm={confirmAsked}
        >
          <p>{t(asking === "reject" && isProposed(settlement) ? "expenses.settlements.closingRejectBody" : `expenses.settlements.ask.${asking}.body`)}</p>
          {asking === "reject" ? <TextField label={t("expenses.settlements.reason")} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} /> : null}
          {asked?.isError ? (
            <p role="alert" className="text-danger">
              {failureText(asked.error, t)}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
