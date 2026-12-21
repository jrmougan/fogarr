import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useAsset } from "@fogarr/module-maintenance/client/use-assets";
import { useAddIssueComment, useUpdateIssue } from "@fogarr/module-maintenance/client/use-issues";
import { assetCategory } from "@fogarr/module-maintenance/domain/catalogs";
import type { Issue } from "@fogarr/module-maintenance/domain/types";
import { ContactPicker, TextAreaField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { appointmentInstant, appointmentToDraft, appointmentValid } from "./issue-draft";
import { AppointmentFields } from "./issue-form";
import { useInstantText } from "./issue-row";
import { ContactLine, ErrorNote, mayDo } from "./shared";

/** «Llamar a un profesional» (F-03): elegir un contacto lo asocia y propone fijar la visita (RF-MAN-35). */
export function ProfessionalSection({ household, issue }: { household: HouseholdView; issue: Issue }) {
  const t = useTranslations();
  const instant = useInstantText(household.timezone);
  const update = useUpdateIssue();
  const asset = useAsset(household.id, issue.assetId ?? "", { enabled: issue.assetId !== null });
  // `null`: sin abrir. Elegir contacto sin tener cita la abre.
  const [appointment, setAppointment] = useState<ReturnType<typeof appointmentToDraft> | null>(null);
  const target = { householdId: household.id, issueId: issue.id };
  const writable = issue.canUpdate && mayDo(household, "maintenance.issue.update");
  const showPicker = writable && can(household, "core.contact.read");
  if (!issue.contact && !issue.appointmentAt && !writable) return null;
  const openAppointment = () => setAppointment(appointmentToDraft(issue.appointmentAt, household.timezone));

  function saveAppointment(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!appointment || !appointmentValid(appointment) || update.isPending) return;
    update.mutate({ ...target, appointmentAt: appointmentInstant(appointment, household.timezone) }, { onSuccess: () => setAppointment(null) });
  }

  return (
    <Card>
      <h2 className="font-semibold">{t("maintenance.issues.professional")}</h2>
      {issue.contact ? <ContactLine household={household} contact={issue.contact} /> : null}
      {showPicker ? (
        <ContactPicker
          household={household}
          value={issue.contactId}
          kinds={asset.data ? assetCategory(asset.data.categoryKey).contactKinds : []}
          label={t(issue.contactId ? "maintenance.issues.changeProfessional" : "maintenance.issues.callProfessional")}
          onChange={(contactId) =>
            update.mutate(
              { ...target, contactId },
              {
                onSuccess: (saved) => {
                  if (saved.contactId && !saved.appointmentAt) setAppointment({ date: "", time: "" });
                },
              },
            )
          }
        />
      ) : null}
      {issue.appointmentAt ? (
        <p className="text-sm" data-testid="issue-appointment">
          {t("maintenance.issues.appointmentOn", { date: instant(issue.appointmentAt) })}
        </p>
      ) : null}
      {appointment ? (
        <form className="flex flex-col gap-3" onSubmit={saveAppointment} noValidate data-testid="appointment-form">
          <AppointmentFields value={appointment} onChange={setAppointment} />
          <div className="flex flex-wrap gap-2">
            {/* Vacía solo se guarda para quitar la que había. */}
            <Button type="submit" disabled={update.isPending || !appointmentValid(appointment) || (appointment.date === "" && !issue.appointmentAt)}>
              {t("maintenance.issues.saveAppointment")}
            </Button>
            <Button variant="secondary" onClick={() => setAppointment(null)}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      ) : writable ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={openAppointment} data-testid="issue-appointment-edit">
            {t(issue.appointmentAt ? "maintenance.issues.changeAppointment" : "maintenance.issues.setAppointment")}
          </Button>
          {issue.appointmentAt ? (
            <Button variant="secondary" disabled={update.isPending} onClick={() => update.mutate({ ...target, appointmentAt: null })}>
              {t("maintenance.issues.removeAppointment")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <ErrorNote error={update.error} />
    </Card>
  );
}

/** Comentarios en orden cronológico; comenta quien puede abrir incidencias. */
export function CommentsSection({ household, issue, memberName }: { household: HouseholdView; issue: Issue; memberName(memberId: string): string }) {
  const t = useTranslations();
  const format = useFormatter();
  const add = useAddIssueComment();
  const [body, setBody] = useState("");

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const text = body.trim();
    if (text === "" || add.isPending) return;
    add.mutate({ householdId: household.id, issueId: issue.id, body: text }, { onSuccess: () => setBody("") });
  }

  return (
    <section className="flex flex-col gap-2" data-testid="issue-comments">
      <h2 className="text-base font-semibold">{t("maintenance.issues.comments")}</h2>
      {issue.comments.length === 0 ? <p className="text-sm text-muted">{t("maintenance.issues.noComments")}</p> : null}
      <ol className="flex flex-col gap-2">
        {issue.comments.map((comment) => (
          <li key={comment.id} className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3 text-sm" data-testid="issue-comment">
            <p className="text-muted">
              {comment.authorMemberId ? memberName(comment.authorMemberId) : t("core.reminders.formerMember")}
              {" · "}
              <time dateTime={comment.createdAt}>{format.dateTime(new Date(comment.createdAt), { dateStyle: "medium", timeStyle: "short", timeZone: household.timezone })}</time>
            </p>
            <p className="break-words whitespace-pre-line">{comment.body}</p>
          </li>
        ))}
      </ol>
      {mayDo(household, "maintenance.issue.create") ? (
        <form className="flex flex-col gap-2" onSubmit={submit} noValidate>
          <TextAreaField label={t("maintenance.issues.addComment")} value={body} maxLength={2_000} onChange={(event) => setBody(event.target.value)} />
          <Button type="submit" variant="secondary" className="self-start" disabled={add.isPending || body.trim() === ""} data-testid="issue-comment-send">
            {t("maintenance.issues.sendComment")}
          </Button>
          <ErrorNote error={add.error} />
        </form>
      ) : null}
    </section>
  );
}
