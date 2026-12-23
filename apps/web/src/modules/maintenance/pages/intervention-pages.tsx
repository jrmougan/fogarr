import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import type { Cost } from "@fogarr/core/contract";
import { useAsset } from "@fogarr/module-maintenance/client/use-assets";
import { useIntervention, useRemoveIntervention, useUpdateIntervention } from "@fogarr/module-maintenance/client/use-interventions";
import { useIssue } from "@fogarr/module-maintenance/client/use-issues";
import { useProperties } from "@fogarr/module-maintenance/client/use-properties";
import type { InterventionDetail } from "@fogarr/module-maintenance/contract";
import { MAINTENANCE_INTERVENTION_KINDS } from "@fogarr/module-maintenance/domain/types";
import { ActivityTimeline, CostBadge, documentsLostWith, ExpenseDocumentsNotice } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, ConfirmDialog } from "@/ui";
import { LinkedFiles } from "../components/files";
import { InterventionForm } from "../components/intervention-form";
import { ChildPage, ReadOnlyNote } from "../components/page";
import type { PresetSearch } from "./search";
import { ContactLine, DataRow, ErrorNote, linkClass, Loaded, mayDo, useFormat, useMemberName } from "../components/shared";
import { useEnumLabel } from "../components/task-text";

/** Alta de un trabajo suelto (`/interventions/new`, RF-MAN-39). */
export function InterventionNewPage({ household, preset, onSaved, onCancel }: { household: HouseholdView; preset: PresetSearch; onSaved(interventionId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const properties = useProperties(household.id);
  const asset = useAsset(household.id, preset.assetId ?? "", { enabled: preset.assetId !== undefined });
  const issue = useIssue(household.id, preset.issueId ?? "", { enabled: preset.issueId !== undefined });
  const waiting = (preset.assetId !== undefined && asset.isPending) || (preset.issueId !== undefined && issue.isPending);
  return (
    <ChildPage household={household} parent="history" title={issue.data ? t("maintenance.issues.visitOf", { title: issue.data.title }) : t("maintenance.work.new")} testId="intervention-new-page">
      {!mayDo(household, "maintenance.intervention.create") ? (
        <Card>
          <ReadOnlyNote />
        </Card>
      ) : waiting ? (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      ) : preset.issueId !== undefined && !issue.data ? (
        // Sin la incidencia, el trabajo se guardaría suelto: se enseña el fallo y se puede reintentar.
        <Loaded query={issue} notFound={t("maintenance.issues.missing")}>
          {() => null}
        </Loaded>
      ) : (
        <Loaded query={properties}>
          {({ items }) => {
            const start = items.find((property) => property.id === (asset.data?.propertyId ?? preset.propertyId)) ?? items.find((property) => property.isDefault) ?? items[0];
            return (
              <InterventionForm
                household={household}
                properties={items}
                issue={issue.data}
                preset={{ propertyId: asset.data?.propertyId ?? start?.id, assetId: asset.data?.id }}
                onSaved={(saved) => (saved ? onSaved(saved.id) : onCancel())}
                onCancel={onCancel}
              />
            );
          }}
        </Loaded>
      )}
    </ChildPage>
  );
}

function InterventionView({ household, intervention, warning, onEdit, onRemoved }: { household: HouseholdView; intervention: InterventionDetail; warning: Cost["warning"]; onEdit(): void; onRemoved(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date } = useFormat();
  const memberName = useMemberName(household.id);
  const update = useUpdateIntervention();
  const remove = useRemoveIntervention();
  const [removing, setRemoving] = useState(false);
  const [deleteExpense, setDeleteExpense] = useState(true);
  const target = { householdId: household.id, interventionId: intervention.id };
  const entity = { refModule: "maintenance", refType: "intervention", refId: intervention.id } as const;
  const writable = mayDo(household, "maintenance.intervention.update");
  const linked = intervention.cost?.status === "LINKED";
  // El aviso de que no se pudo llevar a Gastos solo viene en la respuesta de la escritura.
  const cost = intervention.cost && warning && !linked ? { ...intervention.cost, warning } : intervention.cost;
  return (
    <>
      <h1 className="text-xl font-bold break-words">{intervention.title}</h1>
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("maintenance.work.performedOn")}>{date(intervention.performedOn)}</DataRow>
          <DataRow label={t("maintenance.work.kind")}>{label("interventionKind", intervention.kind, MAINTENANCE_INTERVENTION_KINDS)}</DataRow>
          <DataRow label={t("maintenance.work.performedBy")}>{intervention.performedByMemberId ? memberName(intervention.performedByMemberId) : t("maintenance.work.professional")}</DataRow>
          <DataRow label={t("maintenance.work.contact")}>{intervention.contact ? <ContactLine household={household} contact={intervention.contact} /> : null}</DataRow>
          <DataRow label={t("maintenance.common.asset")}>
            {intervention.assetId && intervention.assetName ? (
              <Link to="/h/$householdId/maintenance/assets/$assetId" params={{ householdId: household.id, assetId: intervention.assetId }} className={linkClass}>
                {intervention.assetName}
              </Link>
            ) : null}
          </DataRow>
          <DataRow label={t("maintenance.entity.task")}>
            {intervention.taskId && intervention.taskTitle ? (
              <Link to="/h/$householdId/maintenance/tasks/$taskId" params={{ householdId: household.id, taskId: intervention.taskId }} className={linkClass}>
                {intervention.taskTitle}
              </Link>
            ) : null}
          </DataRow>
          <DataRow label={t("maintenance.entity.issue")}>
            {intervention.issueId && intervention.issueTitle ? (
              <Link to="/h/$householdId/maintenance/issues/$issueId" params={{ householdId: household.id, issueId: intervention.issueId }} className={linkClass}>
                {intervention.issueTitle}
              </Link>
            ) : null}
          </DataRow>
          <DataRow label={t("maintenance.common.property")}>{intervention.propertyName}</DataRow>
          <DataRow label={t("maintenance.work.duration")}>{intervention.durationMinutes ? t("maintenance.tasks.minutes", { minutes: intervention.durationMinutes }) : null}</DataRow>
          <DataRow label={t("maintenance.common.notes")}>{intervention.notes}</DataRow>
        </dl>
        {intervention.checklistDone.length > 0 ? (
          <div className="flex flex-col gap-1 text-sm">
            <h2 className="font-semibold">{t("maintenance.work.stepsDone")}</h2>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {intervention.checklistDone.map((step) => (
                <li key={step.id}>{step.text}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </Card>
      {cost ? (
        <Card>
          <h2 className="font-semibold">{t("maintenance.work.cost")}</h2>
          <CostBadge householdId={household.id} cost={cost} />
        </Card>
      ) : null}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("maintenance.files.title")}</h2>
        <LinkedFiles household={household} entity={entity} fileRole="photo" accept="image" label={t("maintenance.files.addPhoto")} writable={writable} onAdd={(photoAttachmentIds) => update.mutateAsync({ ...target, photoAttachmentIds })} />
        <LinkedFiles household={household} entity={entity} fileRole="invoice" label={t("maintenance.files.addInvoice")} writable={writable} onAdd={(invoiceAttachmentIds) => update.mutateAsync({ ...target, invoiceAttachmentIds })} />
        <ErrorNote error={update.error} />
      </section>
      <ActivityTimeline household={household} entity={{ moduleId: "maintenance", entityType: "intervention", entityId: intervention.id }} />
      <div className="flex flex-wrap gap-2">
        {writable ? (
          <Button variant="secondary" onClick={onEdit} data-testid="intervention-edit">
            {t("maintenance.common.edit")}
          </Button>
        ) : null}
        {mayDo(household, "maintenance.intervention.delete") ? (
          <Button variant="danger" onClick={() => setRemoving(true)} data-testid="intervention-remove">
            {t("maintenance.common.remove")}
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={removing}
        title={t("maintenance.work.removeTitle", { title: intervention.title })}
        confirmLabel={t("maintenance.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => setRemoving(false)}
        onConfirm={() => remove.mutate({ ...target, ...(linked ? { deleteExpense } : {}) }, { onSuccess: onRemoved })}
      >
        <p>{t("maintenance.work.removeBody")}</p>
        {linked ? <CheckboxField label={t("maintenance.work.deleteExpense")} description={t("maintenance.work.deleteExpenseHint")} checked={deleteExpense} onChange={(event) => setDeleteExpense(event.target.checked)} /> : null}
        {linked && deleteExpense ? <ExpenseDocumentsNotice count={documentsLostWith(intervention.cost)} /> : null}
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </>
  );
}

/** Ficha de un trabajo (`/interventions/{id}`): datos, coste, ficheros, edición y borrado. */
export function InterventionPage({ household, interventionId, editing, onEditing, onRemoved }: { household: HouseholdView; interventionId: string; editing: boolean; onEditing(editing: boolean): void; onRemoved(): void }) {
  const t = useTranslations();
  const intervention = useIntervention(household.id, interventionId);
  const [warning, setWarning] = useState<Cost["warning"]>(undefined);
  const edits = editing && mayDo(household, "maintenance.intervention.update");
  return (
    <ChildPage household={household} parent="history" testId="intervention-page" {...(edits ? { title: t("maintenance.work.edit") } : {})}>
      <Loaded query={intervention} notFound={t("maintenance.work.missing")}>
        {(data) =>
          edits ? (
            <InterventionForm
              key={data.id}
              household={household}
              properties={[]}
              intervention={data}
              onCancel={() => onEditing(false)}
              onSaved={(saved) => {
                setWarning(saved?.cost?.warning);
                onEditing(false);
              }}
            />
          ) : (
            <InterventionView household={household} intervention={data} warning={warning} onEdit={() => onEditing(true)} onRemoved={onRemoved} />
          )
        }
      </Loaded>
    </ChildPage>
  );
}
