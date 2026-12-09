import { useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useRemoveMember, useSetHouseholdStatus } from "@fogarr/core/client";
import { errorText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog } from "@/ui";

type Action = "archive" | "leave";

/**
 * Zona de peligro: archivar o reabrir el hogar (RF-NUC-25, solo quien tiene
 * `core.household.archive`) y salir de él (RF-NUC-37). El hogar personal no admite ninguna.
 */
export function SettingsDangerPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const router = useRouter();
  const navigate = useNavigate();
  const setStatus = useSetHouseholdStatus();
  const leave = useRemoveMember();
  const [action, setAction] = useState<Action | null>(null);
  const archived = household.status === "ARCHIVED";
  const failure = setStatus.error ?? leave.error;

  if (household.type === "PERSONAL") {
    return (
      <p className="text-sm text-muted" data-testid="settings-danger">
        {t("core.settings.personalNotice")}
      </p>
    );
  }

  function changeStatus(status: "ACTIVE" | "ARCHIVED"): void {
    setStatus.mutate({ householdId: household.id, status }, { onSuccess: () => router.invalidate(), onSettled: () => setAction(null) });
  }

  function confirm(): void {
    if (action === "archive") changeStatus("ARCHIVED");
    if (action === "leave") {
      leave.mutate(
        { householdId: household.id, memberId: household.member.id },
        { onSuccess: () => void navigate({ to: "/households", replace: true }), onSettled: () => setAction(null) },
      );
    }
  }

  return (
    <div className="flex flex-col gap-3" data-testid="settings-danger">
      {failure ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(failure) ?? t("core.server.unreachable")}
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
          <Card title={t("core.settings.archiveTitle")}>
            <p className="text-sm text-muted">{t("core.settings.archiveBody")}</p>
            <Button variant="danger" className="self-start" disabled={setStatus.isPending} onClick={() => setAction("archive")}>
              {t("core.settings.archive")}
            </Button>
          </Card>
        )
      ) : null}
      <Card title={t("core.settings.leaveTitle")}>
        <p className="text-sm text-muted">{t("core.settings.leaveBody")}</p>
        <Button variant="danger" className="self-start" disabled={leave.isPending} onClick={() => setAction("leave")}>
          {t("core.settings.leave")}
        </Button>
      </Card>
      <ConfirmDialog
        open={action !== null}
        title={t(action === "leave" ? "core.settings.leaveConfirm" : "core.settings.archiveConfirm", { name: household.name })}
        confirmLabel={t(action === "leave" ? "core.settings.leave" : "core.settings.archive")}
        cancelLabel={t("common.cancel")}
        danger
        pending={setStatus.isPending || leave.isPending}
        onCancel={() => setAction(null)}
        onConfirm={confirm}
      >
        <p>{t(action === "leave" ? "core.settings.leaveBody" : "core.settings.archiveBody")}</p>
      </ConfirmDialog>
    </div>
  );
}
