import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { useDuplicateAsset, useRemoveAsset, useReplaceAsset, useRetireAsset, useUpdateAsset } from "@fogarr/module-maintenance/client/use-assets";
import { useProperties } from "@fogarr/module-maintenance/client/use-properties";
import type { Asset } from "@fogarr/module-maintenance/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, ConfirmDialog, TextField } from "@/ui";
import { newAssetDraft } from "./asset-draft";
import { AssetForm } from "./asset-form";
import { actionLinkClass, ErrorNote, Loaded, mayDo } from "./shared";

/** «Sustituir» (RF-MAN-11, F-07): retira éste y da de alta el nuevo, con su categoría y su estancia. */
export function ReplaceAssetForm({ household, asset, onReplaced, onCancel }: { household: HouseholdView; asset: Asset; onReplaced(assetId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const properties = useProperties(household.id, { includeArchived: true });
  const replace = useReplaceAsset();
  const [retiredOn, setRetiredOn] = useState<string>(today);
  const [reason, setReason] = useState("");
  const [copyTasks, setCopyTasks] = useState(true);
  const [initial] = useState(() => ({ ...newAssetDraft({ propertyId: asset.propertyId, categoryKey: asset.categoryKey, roomId: asset.roomId }), name: asset.name }));
  const invalid = !isPlainDate(retiredOn) || retiredOn > today;
  const recurring = asset.tasks.some((task) => task.recurrence !== null);
  return (
    <section className="flex flex-col gap-4" data-testid="asset-replace">
      <h2 className="text-lg font-semibold">{t("maintenance.assets.replaceTitle", { name: asset.name })}</h2>
      <Card>
        <TextField label={t("maintenance.assets.retiredOn")} type="date" value={retiredOn} max={today} required onChange={(event) => setRetiredOn(event.target.value)} {...(invalid ? { hint: t("maintenance.assets.error.retiredOn"), "aria-invalid": true as const } : {})} />
        <TextField label={t("maintenance.assets.retiredReason")} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
        {recurring ? <CheckboxField label={t("maintenance.assets.copyTasks")} description={t("maintenance.assets.copyTasksHint")} checked={copyTasks} onChange={(event) => setCopyTasks(event.target.checked)} /> : null}
      </Card>
      <h3 className="font-semibold">{t("maintenance.assets.newOne")}</h3>
      <Loaded query={properties}>
        {(list) => (
          <AssetForm
            household={household}
            properties={list.items.filter((property) => property.archivedAt === null || property.id === asset.propertyId)}
            initial={initial}
            pending={replace.isPending}
            error={replace.error}
            submitLabel={t("maintenance.assets.replace")}
            onCancel={onCancel}
            onSubmit={({ create }) => {
              if (invalid) return;
              replace.mutate(
                { householdId: household.id, assetId: asset.id, retiredOn, ...(reason.trim() ? { reason: reason.trim() } : {}), newAsset: create, copyTasks: recurring && copyTasks },
                { onSuccess: (saved) => onReplaced(saved.id) },
              );
            }}
          />
        )}
      </Loaded>
    </section>
  );
}

/** Editar, retirar, sustituir, duplicar y borrar. Con historial no se borra: se retira (RF-MAN-12). */
export function AssetActions({ household, asset, onReplace, onOpen, onRemoved }: { household: HouseholdView; asset: Asset; onReplace(): void; onOpen(assetId: string): void; onRemoved(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const retire = useRetireAsset();
  const update = useUpdateAsset();
  const duplicate = useDuplicateAsset();
  const remove = useRemoveAsset();
  const [dialog, setDialog] = useState<"retire" | "remove" | null>(null);
  const [retiredOn, setRetiredOn] = useState<string>(today);
  const [reason, setReason] = useState("");
  const target = { householdId: household.id, assetId: asset.id };
  const canUpdate = mayDo(household, "maintenance.asset.update");
  const canCreate = mayDo(household, "maintenance.asset.create");
  const retired = asset.status === "RETIRED";
  const close = () => {
    setDialog(null);
    retire.reset();
    remove.reset();
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="asset-actions">
        {canUpdate ? (
          <Link to="/h/$householdId/maintenance/assets/$assetId/edit" params={target} className={actionLinkClass} data-testid="asset-edit">
            {t("maintenance.common.edit")}
          </Link>
        ) : null}
        {canUpdate && !retired ? (
          <Button variant="secondary" onClick={() => setDialog("retire")} data-testid="asset-retire">
            {t("maintenance.assets.retire")}
          </Button>
        ) : null}
        {canUpdate && retired ? (
          <Button variant="secondary" disabled={update.isPending} onClick={() => update.mutate({ ...target, status: "IN_USE" })} data-testid="asset-restore">
            {t("maintenance.assets.restore")}
          </Button>
        ) : null}
        {canUpdate && canCreate && !retired ? (
          <Button variant="secondary" onClick={onReplace} data-testid="asset-replace-open">
            {t("maintenance.assets.replace")}
          </Button>
        ) : null}
        {canCreate ? (
          <Button variant="secondary" disabled={duplicate.isPending} onClick={() => duplicate.mutate(target, { onSuccess: (saved) => onOpen(saved.id) })} data-testid="asset-duplicate">
            {t("maintenance.assets.duplicate")}
          </Button>
        ) : null}
        {mayDo(household, "maintenance.asset.delete") && !asset.hasHistory ? (
          <Button variant="danger" onClick={() => setDialog("remove")} data-testid="asset-remove">
            {t("maintenance.common.remove")}
          </Button>
        ) : null}
      </div>
      <ErrorNote error={update.error ?? duplicate.error} />
      <ConfirmDialog
        open={dialog === "retire"}
        title={t("maintenance.assets.retireTitle", { name: asset.name })}
        confirmLabel={t("maintenance.assets.retire")}
        cancelLabel={t("common.cancel")}
        pending={retire.isPending}
        confirmDisabled={!isPlainDate(retiredOn) || retiredOn > today}
        onCancel={close}
        onConfirm={() => retire.mutate({ ...target, retiredOn, ...(reason.trim() ? { reason: reason.trim() } : {}) }, { onSuccess: close })}
      >
        <p>{t("maintenance.assets.retireBody")}</p>
        <TextField label={t("maintenance.assets.retiredOn")} type="date" value={retiredOn} max={today} required onChange={(event) => setRetiredOn(event.target.value)} />
        <TextAreaField label={t("maintenance.assets.retiredReason")} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
        <ErrorNote error={retire.error} />
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog === "remove"}
        title={t("maintenance.assets.removeTitle", { name: asset.name })}
        confirmLabel={t("maintenance.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={close}
        onConfirm={() => remove.mutate(target, { onSuccess: onRemoved })}
      >
        <p>{t("maintenance.assets.removeBody")}</p>
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </>
  );
}
