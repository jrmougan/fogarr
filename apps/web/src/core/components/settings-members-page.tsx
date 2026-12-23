import { useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateMember, useMembers, useRemoveMember, useUpdateMember } from "@fogarr/core/client";
import type { Member } from "@fogarr/core/contract";
import { ASSIGNABLE_ROLES, canRemoveMember, checkRoleChange, type AssignableRole, type MemberRole } from "@fogarr/core/kernel";
import { failureText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, ConfirmDialog, SelectField, TextField } from "@/ui";
import { canClaimFor, ClaimMemberDialog } from "./claim-member-dialog";

/** Roles que este miembro puede dar a `member` (las mismas reglas que aplica el servidor). */
function assignableRoles(household: HouseholdView, member: Member): AssignableRole[] {
  if (!can(household, "core.member.manage") || member.status !== "ACTIVE") return [];
  return ASSIGNABLE_ROLES.filter(
    (role) =>
      role !== member.role &&
      checkRoleChange({
        actorRole: household.member.role as MemberRole,
        self: member.isSelf,
        targetRole: member.role as MemberRole,
        targetHasAccount: member.hasAccount,
        newRole: role,
      }) === "ok",
  );
}

function MemberRow({ household, member, onRemove, onClaim }: { household: HouseholdView; member: Member; onRemove(member: Member): void; onClaim(member: Member): void }) {
  const t = useTranslations();
  const router = useRouter();
  const update = useUpdateMember();
  const roles = assignableRoles(household, member);
  const removable =
    !member.isSelf &&
    member.status === "ACTIVE" &&
    can(household, "core.member.manage") &&
    canRemoveMember(household.member.role as MemberRole, member.role as MemberRole);

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-member={member.displayName}>
      <span className="flex flex-1 flex-col">
        <span className="font-medium">
          {member.displayName}
          {member.isSelf ? <span className="text-muted"> · {t("core.member.you")}</span> : null}
        </span>
        <span className="text-sm text-muted">
          {member.status === "ACTIVE" ? t(`core.member.roles.${member.role}`) : t(`core.member.status.${member.status}`)}
          {member.hasAccount ? null : ` · ${t("core.member.noAccount")}`}
        </span>
        {update.isError ? (
          <span role="alert" className="text-sm text-danger">
            {failureText(update.error, t)}
          </span>
        ) : null}
      </span>
      {roles.length > 0 ? (
        <SelectField
          label={t("core.member.roleOf", { name: member.displayName })}
          value={member.role}
          disabled={update.isPending}
          onChange={(event) =>
            update.mutate(
              { householdId: household.id, memberId: member.id, role: event.target.value as AssignableRole },
              { onSuccess: () => router.invalidate() },
            )
          }
          options={[member.role, ...roles].map((role) => ({ value: role, label: t(`core.member.roles.${role}`) }))}
        />
      ) : null}
      {canClaimFor(household, member) ? (
        <Button variant="secondary" onClick={() => onClaim(member)} aria-label={t("core.member.claimOf", { name: member.displayName })}>
          {t("core.member.claim")}
        </Button>
      ) : null}
      {removable ? (
        <Button variant="secondary" onClick={() => onRemove(member)} aria-label={t("core.member.removeOf", { name: member.displayName })}>
          {t("core.member.remove")}
        </Button>
      ) : null}
    </li>
  );
}

function MyNameForm({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const router = useRouter();
  const update = useUpdateMember();
  const [name, setName] = useState(household.member.displayName);
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (update.isPending) return;
    update.mutate({ householdId: household.id, memberId: household.member.id, displayName: name.trim() }, { onSuccess: () => router.invalidate() });
  }
  return (
    <Card>
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <TextField label={t("core.member.myName")} value={name} onChange={(event) => setName(event.target.value)} required maxLength={60} />
        {update.isError ? (
          <p role="alert" className="text-sm text-danger">
            {failureText(update.error, t)}
          </p>
        ) : null}
        <Button type="submit" variant="secondary" className="self-start" disabled={update.isPending || name.trim().length === 0}>
          {t("common.save")}
        </Button>
      </form>
    </Card>
  );
}

function AddMemberForm({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const create = useCreateMember();
  const [name, setName] = useState("");
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (create.isPending) return;
    create.mutate({ householdId: household.id, displayName: name.trim() }, { onSuccess: () => setName("") });
  }
  return (
    <Card title={t("core.member.addTitle")}>
      <p className="text-sm text-muted">{t("core.member.addIntro")}</p>
      <form className="flex flex-col gap-3" onSubmit={submit} data-testid="member-add">
        <TextField label={t("core.setup.name")} value={name} onChange={(event) => setName(event.target.value)} required maxLength={60} />
        {create.isError ? (
          <p role="alert" className="text-sm text-danger">
            {failureText(create.error, t)}
          </p>
        ) : null}
        <Button type="submit" className="self-start" disabled={create.isPending || name.trim().length === 0}>
          {t("core.member.add")}
        </Button>
      </form>
    </Card>
  );
}

/**
 * Miembros del hogar (RF-NUC-30): lista, cambio de rol (RF-NUC-34), alta de miembros sin
 * cuenta (RF-NUC-32), darles una (RF-NUC-33) y expulsión (RF-NUC-38). Los controles se ocultan según los permisos;
 * quien decide es el servidor.
 */
export function SettingsMembersPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const manage = can(household, "core.member.manage");
  const { data, isPending } = useMembers(household.id, { includeInactive: manage });
  const remove = useRemoveMember();
  const [target, setTarget] = useState<Member | null>(null);
  const [claiming, setClaiming] = useState<Member | null>(null);
  const [anonymize, setAnonymize] = useState(false);
  const active = (data?.items ?? []).filter((member) => member.status === "ACTIVE");
  const former = (data?.items ?? []).filter((member) => member.status !== "ACTIVE");
  const writable = household.status !== "ARCHIVED";

  function close(): void {
    setTarget(null);
    setAnonymize(false);
    remove.reset();
  }

  return (
    <div className="flex flex-col gap-4" data-testid="settings-members">
      {isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      <ul className="flex flex-col gap-2" data-testid="members-active">
        {active.map((member) => (
          <MemberRow key={member.id} household={household} member={member} onRemove={setTarget} onClaim={setClaiming} />
        ))}
      </ul>
      {writable ? <MyNameForm household={household} /> : null}
      {can(household, "core.member.createManaged") && household.type !== "PERSONAL" ? <AddMemberForm household={household} /> : null}
      {former.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-muted">{t("core.member.formerSection")}</h2>
          <ul className="flex flex-col gap-2" data-testid="members-former">
            {former.map((member) => (
              <MemberRow key={member.id} household={household} member={member} onRemove={setTarget} onClaim={setClaiming} />
            ))}
          </ul>
        </section>
      ) : null}
      <ClaimMemberDialog household={household} member={claiming} onClose={() => setClaiming(null)} />
      <ConfirmDialog
        open={target !== null}
        title={t("core.member.removeTitle", { name: target?.displayName ?? "" })}
        confirmLabel={t("core.member.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={close}
        onConfirm={() => {
          if (target) remove.mutate({ householdId: household.id, memberId: target.id, anonymize }, { onSuccess: close });
        }}
      >
        <p>{t("core.member.removeBody")}</p>
        {target && !target.hasAccount ? (
          <CheckboxField label={t("core.member.anonymize")} checked={anonymize} onChange={(event) => setAnonymize(event.target.checked)} />
        ) : null}
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {failureText(remove.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
