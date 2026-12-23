import { useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useRemoveMember, useSetHouseholdStatus } from "@fogarr/core/client";
import { failureText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog } from "@/ui";
import { ConvertHouseholdCard, DeleteHouseholdCard, TransferOwnershipCard } from "./household-ownership-cards";

type Action = "archive" | "settle" | "resume" | "leave";

/** Textos del diálogo de confirmación de cada acción. */
const CONFIRM = {
  archive: { title: "core.settings.archiveConfirm", label: "core.settings.archive", body: "core.settings.archiveBody", danger: true },
  settle: { title: "core.settings.settleConfirm", label: "core.settings.settle", body: "core.settings.settleBody", danger: false },
  resume: { title: "core.settings.resumeConfirm", label: "core.settings.resume", body: "core.settings.resumeBody", danger: false },
  leave: { title: "core.settings.leaveConfirm", label: "core.settings.leave", body: "core.settings.leaveBody", danger: true },
} as const;

/**
 * Zona de peligro: el estado del hogar (RF-NUC-25, solo quien tiene `core.household.archive`):
 * pasar a «saldando cuentas» (`SETTLING`) y volver a activo, archivar y reabrir; y salir de
 * él (RF-NUC-37). Solo quien es propietario: convertir un grupo en hogar (RF-NUC-26), pasar la
 * propiedad (RF-NUC-35) y borrarlo, también archivado (RF-NUC-28). El hogar personal no admite
 * ninguna. Todo, salvo reabrir, pide confirmación.
 */
export function SettingsDangerPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const router = useRouter();
  const navigate = useNavigate();
  const setStatus = useSetHouseholdStatus();
  const leave = useRemoveMember();
  const [action, setAction] = useState<Action | null>(null);
  const [message, setMessage] = useState("");
  const owner = can(household, "core.household.delete");
  const archived = household.status === "ARCHIVED";
  const settling = household.status === "SETTLING";
  const failure = setStatus.error ?? leave.error;
  const dialog = CONFIRM[action ?? "archive"];

  if (household.type === "PERSONAL") {
    return (
      <p className="text-sm text-muted" data-testid="settings-danger">
        {t("core.settings.personalNotice")}
      </p>
    );
  }

  function changeStatus(status: "ACTIVE" | "SETTLING" | "ARCHIVED"): void {
    setStatus.mutate({ householdId: household.id, status }, { onSuccess: () => router.invalidate(), onSettled: () => setAction(null) });
  }

  function confirm(): void {
    if (action === "archive") changeStatus("ARCHIVED");
    if (action === "settle") changeStatus("SETTLING");
    if (action === "resume") changeStatus("ACTIVE");
    if (action === "leave") {
      leave.mutate(
        { householdId: household.id, memberId: household.member.id },
        { onSuccess: () => void navigate({ to: "/households", replace: true }), onSettled: () => setAction(null) },
      );
    }
  }

  return (
    <div className="flex flex-col gap-3" data-testid="settings-danger">
      {/* Siempre montado: un lector de pantalla anuncia el cambio. */}
      <output className="text-sm empty:hidden" data-testid="settings-danger-message">
        {message}
      </output>
      {failure ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(failure, t)}
        </p>
      ) : null}
      {can(household, "core.household.archive") ? (
        archived ? (
          <Card title={t("core.settings.reopenTitle")}>
            <p className="text-sm text-muted">{t("core.settings.reopenBody")}</p>
            <Button className="self-start" disabled={setStatus.isPending} onClick={() => changeStatus("ACTIVE")}>
              {t("core.settings.reopen")}
            </Button>
          </Card>
        ) : (
          <>
            {settling ? (
              <Card title={t("core.settings.resumeTitle")}>
                <p className="text-sm text-muted">{t("core.settings.resumeBody")}</p>
                <Button className="self-start" disabled={setStatus.isPending} onClick={() => setAction("resume")} data-testid="household-resume">
                  {t("core.settings.resume")}
                </Button>
              </Card>
            ) : (
              <Card title={t("core.settings.settleTitle")}>
                <p className="text-sm text-muted">{t("core.settings.settleBody")}</p>
                <Button variant="secondary" className="self-start" disabled={setStatus.isPending} onClick={() => setAction("settle")} data-testid="household-settle">
                  {t("core.settings.settle")}
                </Button>
              </Card>
            )}
            <Card title={t("core.settings.archiveTitle")}>
              <p className="text-sm text-muted">{t("core.settings.archiveBody")}</p>
              <Button variant="danger" className="self-start" disabled={setStatus.isPending} onClick={() => setAction("archive")}>
                {t("core.settings.archive")}
              </Button>
            </Card>
          </>
        )
      ) : null}
      {household.type === "GROUP" && !archived && can(household, "core.household.archive") ? <ConvertHouseholdCard household={household} onDone={setMessage} /> : null}
      {owner ? <TransferOwnershipCard household={household} onDone={setMessage} /> : null}
      <Card title={t("core.settings.leaveTitle")}>
        <p className="text-sm text-muted">{t("core.settings.leaveBody")}</p>
        <Button variant="danger" className="self-start" disabled={leave.isPending} onClick={() => setAction("leave")}>
          {t("core.settings.leave")}
        </Button>
      </Card>
      {owner ? <DeleteHouseholdCard household={household} /> : null}
      <ConfirmDialog
        open={action !== null}
        title={t(dialog.title, { name: household.name })}
        confirmLabel={t(dialog.label)}
        cancelLabel={t("common.cancel")}
        danger={dialog.danger}
        pending={setStatus.isPending || leave.isPending}
        onCancel={() => setAction(null)}
        onConfirm={confirm}
      >
        <p>{t(dialog.body)}</p>
      </ConfirmDialog>
    </div>
  );
}
