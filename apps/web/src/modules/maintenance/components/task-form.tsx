import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { useAsset } from "@fogarr/module-maintenance/client/use-assets";
import { useMaintenanceSettings } from "@fogarr/module-maintenance/client/use-overview";
import { useCreateTask, useUpdateTask } from "@fogarr/module-maintenance/client/use-tasks";
import { assetCategory } from "@fogarr/module-maintenance/domain/catalogs";
import { MAX_RECURRENCE_EVERY } from "@fogarr/module-maintenance/domain/schedule";
import { MAINTENANCE_PRIORITIES, MAX_CHECKLIST_STEPS, MAX_SUPPLIES, type MaintenanceAssigneeMode, type Property, type Task } from "@fogarr/module-maintenance/domain/types";
import { ContactPicker, LeadTimesField, MemberOrderField, TextAreaField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, SelectField, TextField } from "@/ui";
import { AssetField, LinesField, MembersField, PropertyField, RecurrenceFields, RoomField } from "./fields";
import { FormActions } from "./form-actions";
import { draftToCreate, draftToUpdate, effectiveMode, MAX_MINUTES, taskDraftError, taskToDraft, type TaskDraft, type TaskDraftError } from "./task-draft";

/** Quién la hace: cualquiera, miembros fijos o por turnos (solo si se repite). */
function AssigneeFields({ household, draft, set }: { household: HouseholdView; draft: TaskDraft; set(patch: Partial<TaskDraft>): void }) {
  const t = useTranslations();
  const [initial] = useState(draft.rotationMemberIds);
  const members = useMembers(household.id, { includeInactive: true });
  const people = (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" || initial.includes(member.id));
  const mode = effectiveMode(draft);
  const modes: MaintenanceAssigneeMode[] = draft.unit === "" ? ["ANYONE", "FIXED"] : ["ANYONE", "FIXED", "ROTATION"];
  return (
    <>
      <SelectField
        label={t("maintenance.form.assignee")}
        {...(mode === "ROTATION" ? { hint: t("maintenance.form.rotationHint") } : {})}
        value={mode}
        options={modes.map((value) => ({ value, label: t(`maintenance.assigneeMode.${value}`) }))}
        onChange={(event) => set({ assigneeMode: modes.find((value) => value === event.target.value) ?? "ANYONE" })}
      />
      {mode === "FIXED" ? <MembersField householdId={household.id} legend={t("maintenance.form.assignees")} value={draft.assigneeMemberIds} onChange={(assigneeMemberIds) => set({ assigneeMemberIds })} /> : null}
      {mode === "ROTATION" ? <MemberOrderField value={draft.rotationMemberIds} people={people} onChange={(rotationMemberIds) => set({ rotationMemberIds })} /> : null}
    </>
  );
}

/** Alta y edición de una tarea. En la edición no hay fecha: se cambia posponiéndola desde la ficha. */
export function TaskForm({
  household,
  properties,
  initial,
  task,
  onSaved,
  onCancel,
}: {
  household: HouseholdView;
  properties: readonly Property[];
  /** Punto de partida del alta (en blanco o de una plantilla). */
  initial?: TaskDraft;
  task?: Task;
  onSaved(taskId: string): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const create = useCreateTask();
  const update = useUpdateTask();
  // El punto de partida no cambia aunque la tarea se vuelva a leer: se envía la diferencia con lo que se vio.
  const [original] = useState<TaskDraft | undefined>(() => (task ? taskToDraft(task) : initial));
  const [draft, setDraft] = useState<TaskDraft | undefined>(original);
  const [problem, setProblem] = useState<TaskDraftError | null>(null);
  // Las antelaciones propias se eligen abriéndolas; vacías, valen las del ajuste.
  const [ownLeads, setOwnLeads] = useState((original?.leadTimes.length ?? 0) > 0);
  const settings = useMaintenanceSettings(household.id);
  const asset = useAsset(household.id, draft?.assetId ?? "", { enabled: Boolean(draft?.assetId) });
  const mutation = task ? update : create;
  if (!draft || !original) return null;

  const set = (patch: Partial<TaskDraft>) => {
    setProblem(null);
    setDraft((current) => (current ? { ...current, ...patch } : current));
  };

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending || !draft || !original) return;
    const found = taskDraftError(draft, !task);
    setProblem(found);
    if (found) return;
    if (!task) {
      create.mutate({ householdId: household.id, ...draftToCreate(draft) }, { onSuccess: (saved) => onSaved(saved.id) });
      return;
    }
    const changes = draftToUpdate(draft, original);
    if (Object.keys(changes).length === 0) onSaved(task.id);
    else update.mutate({ householdId: household.id, taskId: task.id, ...changes }, { onSuccess: () => onSaved(task.id) });
  }

  return (
    // `noValidate`: el problema se dice debajo, con el campo por su nombre, también si está plegado.
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="task-form">
      <Card>
        <TextField label={t("maintenance.form.title")} value={draft.title} maxLength={120} required onChange={(event) => set({ title: event.target.value })} />
        <PropertyField properties={properties} value={draft.propertyId} onChange={(propertyId) => set({ propertyId, assetId: "", roomId: "" })} />
        {can(household, "maintenance.asset.read") ? (
          <AssetField
            householdId={household.id}
            propertyId={draft.propertyId || undefined}
            value={draft.assetId}
            current={asset.data ? { id: asset.data.id, name: asset.data.name } : task?.assetId && task.assetName ? { id: task.assetId, name: task.assetName } : undefined}
            emptyLabel={t("maintenance.form.wholeProperty")}
            onChange={(assetId) => set({ assetId, roomId: "" })}
          />
        ) : null}
        {draft.assetId ? null : <RoomField properties={properties} propertyId={draft.propertyId} value={draft.roomId} onChange={(roomId) => set({ roomId })} />}
      </Card>
      <Card>
        {task ? null : <TextField label={t("maintenance.form.firstDate")} type="date" value={draft.dueDate} required onChange={(event) => set({ dueDate: event.target.value })} />}
        <RecurrenceFields draft={draft} set={set} />
      </Card>
      <Card>
        <AssigneeFields household={household} draft={draft} set={set} />
      </Card>
      <Card>
        <TextAreaField label={t("maintenance.form.instructions")} value={draft.description} maxLength={4_000} onChange={(event) => set({ description: event.target.value })} />
        <LinesField
          legend={t("maintenance.tasks.steps")}
          itemLabel={(number) => t("maintenance.form.step", { number })}
          addLabel={t("maintenance.form.addStep")}
          max={MAX_CHECKLIST_STEPS}
          maxLength={200}
          value={draft.steps}
          onChange={(steps) => set({ steps })}
        />
        <LinesField
          legend={t("maintenance.supplies.title")}
          hint={t("maintenance.form.suppliesHint")}
          itemLabel={(number) => t("maintenance.form.supply", { number })}
          addLabel={t("maintenance.form.addSupply")}
          max={MAX_SUPPLIES}
          maxLength={120}
          value={draft.supplies}
          onChange={(supplies) => set({ supplies })}
        />
      </Card>
      <Card>
        {ownLeads ? (
          <>
            <LeadTimesField value={draft.leadTimes} saved={original.leadTimes} hint={t("maintenance.form.leadsEmpty")} onChange={(leadTimes) => set({ leadTimes })} />
            <Button
              variant="secondary"
              className="self-start"
              onClick={() => {
                setOwnLeads(false);
                set({ leadTimes: [] });
              }}
            >
              {t("maintenance.form.useDefaultLeads")}
            </Button>
          </>
        ) : (
          <>
            <p className="text-sm">{t("maintenance.form.defaultLeads")}</p>
            <Button
              variant="secondary"
              className="self-start"
              onClick={() => {
                setOwnLeads(true);
                set({ leadTimes: settings.data?.taskLeadTimes ?? [] });
              }}
            >
              {t("maintenance.form.ownLeads")}
            </Button>
          </>
        )}
      </Card>
      <Card>
        <SelectField
          label={t("maintenance.form.priority")}
          value={draft.priority}
          options={MAINTENANCE_PRIORITIES.map((value) => ({ value, label: t(`maintenance.priority.${value}`) }))}
          onChange={(event) => set({ priority: MAINTENANCE_PRIORITIES.find((value) => value === event.target.value) ?? "NORMAL" })}
        />
        <TextField label={t("maintenance.form.minutes")} type="number" inputMode="numeric" min={1} max={MAX_MINUTES} value={draft.minutes} onChange={(event) => set({ minutes: event.target.value })} />
        <CheckboxField label={t("maintenance.form.professional")} description={t("maintenance.form.professionalHint")} checked={draft.requiresProfessional} onChange={(event) => set({ requiresProfessional: event.target.checked })} />
        {can(household, "core.contact.read") ? (
          <ContactPicker household={household} value={draft.contactId} onChange={(contactId) => set({ contactId })} kinds={asset.data ? assetCategory(asset.data.categoryKey).contactKinds : []} label={t("maintenance.work.contact")} />
        ) : null}
      </Card>
      <FormActions problem={problem ? t(`maintenance.form.error.${problem}`, { max: MAX_RECURRENCE_EVERY }) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
