import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useMembers, useRemoveHousehold, useSetHouseholdType, useTransferOwnership } from "@fogarr/core/client";
import { api } from "@/core/api";
import { leaveWithFreshPage } from "@/core/auth";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, SelectField, TextField } from "@/ui";
import { ErrorNote, QueryNote } from "./admin-parts";
import { IdentityProofField, useIdentityProof } from "./identity-proof";
import { useOneShot, useSecurityErrorText } from "./use-one-shot";

interface CardProps {
  household: HouseholdView;
  /** Lo hecho se cuenta en la página: tras pasar la propiedad, estas tarjetas desaparecen. */
  onDone(message: string): void;
}

/** `GROUP → HOME` (RF-NUC-26). */
export function ConvertHouseholdCard({ household, onDone }: CardProps) {
  const t = useTranslations();
  const router = useRouter();
  const setType = useSetHouseholdType();
  const [open, setOpen] = useState(false);

  function close(): void {
    setOpen(false);
    setType.reset();
  }

  return (
    <Card title={t("core.settings.convertTitle")}>
      <p className="text-sm text-muted">{t("core.settings.convertBody")}</p>
      <Button variant="secondary" className="self-start" onClick={() => setOpen(true)} data-testid="household-convert">
        {t("core.settings.convert")}
      </Button>
      <ConfirmDialog
        open={open}
        title={t("core.settings.convertConfirm", { name: household.name })}
        confirmLabel={t("core.settings.convert")}
        cancelLabel={t("common.cancel")}
        pending={setType.isPending}
        onCancel={close}
        onConfirm={() =>
          setType.mutate(
            { householdId: household.id, type: "HOME" },
            {
              onSuccess: () => {
                close();
                onDone(t("core.settings.converted"));
                void router.invalidate();
              },
            },
          )
        }
      >
        <p>{t("core.settings.convertBody")}</p>
        {setType.isError ? <ErrorNote error={setType.error} /> : null}
      </ConfirmDialog>
    </Card>
  );
}

/** Pasar la propiedad a otro miembro activo con cuenta (RF-NUC-35): como borrar el hogar, pide quién eres. */
export function TransferOwnershipCard({ household, onDone }: CardProps) {
  const t = useTranslations();
  const router = useRouter();
  const members = useMembers(household.id);
  const errorTextOf = useSecurityErrorText();
  const proof = useIdentityProof();
  const transfer = useTransferOwnership();
  const { pending, run } = useOneShot();
  const [failure, setFailure] = useState<string | null>(null);
  const [memberId, setMemberId] = useState("");
  const [open, setOpen] = useState(false);
  const candidates = (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" && member.hasAccount && !member.isSelf);
  const target = candidates.find((member) => member.id === memberId);
  const writable = can(household, "core.household.transferOwnership");

  function close(): void {
    setOpen(false);
    setFailure(null);
    proof.setPassword("");
  }

  function start(): void {
    // «Has entrado hace poco» caduca mientras la página está abierta.
    void proof.check.refetch();
    setOpen(true);
  }

  async function submit(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    if (pending || !target || !proof.ready) return;
    setFailure(null);
    const result = await run(transfer, { householdId: household.id, memberId: target.id, ...proof.input });
    if (result.ok) {
      close();
      onDone(t("core.settings.transferred", { member: target.displayName }));
      void router.invalidate();
      return;
    }
    setFailure(errorTextOf(result.error));
    proof.failed(result.error);
  }

  let body;
  if (!writable) body = <p className="text-sm">{t("core.settings.transferArchived")}</p>;
  else if (!members.data) body = <QueryNote query={members} />;
  else if (candidates.length === 0) {
    body = (
      <>
        <p className="text-sm">{t("core.settings.transferNobody")}</p>
        <Link to="/h/$householdId/settings/invites" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-primary underline">
          {t("core.settings.invites")}
        </Link>
      </>
    );
  } else {
    body = (
      <>
        <SelectField
          label={t("core.settings.transferTo")}
          value={target ? memberId : ""}
          onChange={(event) => setMemberId(event.target.value)}
          options={[{ value: "", label: t("core.settings.transferChoose") }, ...candidates.map((member) => ({ value: member.id, label: member.displayName }))]}
        />
        <Button variant="danger" className="self-start" disabled={!target} onClick={start} data-testid="household-transfer">
          {t("core.settings.transfer")}
        </Button>
      </>
    );
  }

  return (
    <Card title={t("core.settings.transferTitle")}>
      <p className="text-sm text-muted">{t("core.settings.transferBody")}</p>
      {body}
      <ConfirmDialog
        open={open && target !== undefined}
        title={t("core.settings.transferConfirm", { name: household.name, member: target?.displayName ?? "" })}
        confirmLabel={t("core.settings.transfer")}
        cancelLabel={t("common.cancel")}
        danger
        pending={pending}
        confirmDisabled={!proof.ready}
        onCancel={close}
        onConfirm={() => void submit()}
      >
        <p>{t("core.settings.transferConfirmBody", { member: target?.displayName ?? "" })}</p>
        <form className="flex flex-col gap-3 text-text" onSubmit={(event) => void submit(event)} data-testid="household-transfer-form">
          {proof.check.data ? <IdentityProofField proof={proof} disabled={pending} /> : <QueryNote query={proof.check} />}
          {failure ? (
            <p role="alert" className="text-danger" data-testid="household-transfer-error">
              {failure}
            </p>
          ) : null}
        </form>
      </ConfirmDialog>
    </Card>
  );
}

/**
 * Borrar el hogar (RF-NUC-28), también archivado: el nombre escrito a mano y quién eres. Se cierra ya, y desde
 * `/households` se puede recuperar durante 7 días. Al terminar se
 * sale a `/households` con una página nueva: nada de esta pantalla vuelve a pedir un hogar cerrado.
 */
export function DeleteHouseholdCard({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const errorTextOf = useSecurityErrorText();
  const members = useMembers(household.id);
  const proof = useIdentityProof();
  const remove = useRemoveHousehold();
  const { pending, run } = useOneShot();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const others = members.data?.items.filter((member) => member.status === "ACTIVE" && member.hasAccount && !member.isSelf).length;
  const busy = pending || done;
  const ready = proof.ready && name.trim().normalize() === household.name.trim().normalize();
  const people = others === undefined ? null : <p className="text-sm font-medium" data-testid="household-delete-people">{t("core.settings.deletePeople", { count: others })}</p>;

  function start(): void {
    // «Has entrado hace poco» caduca mientras la página está abierta.
    void proof.check.refetch();
    setOpen(true);
  }

  function close(): void {
    setOpen(false);
    setName("");
    setFailure(null);
    proof.setPassword("");
  }

  async function submit(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    if (busy || !ready) return;
    setFailure(null);
    const result = await run(remove, { householdId: household.id, confirmName: name.trim(), ...proof.input });
    if (result.ok) {
      setDone(true);
      proof.setPassword("");
      leaveWithFreshPage("/households", { queryClient, api });
      return;
    }
    setFailure(errorTextOf(result.error));
    proof.failed(result.error);
  }

  return (
    <Card title={t("core.settings.deleteTitle")}>
      <p className="text-sm text-muted">{t("core.settings.deleteBody")}</p>
      {people}
      <p className="text-sm text-muted">{t("core.settings.deleteExport")}</p>
      {can(household, "core.household.export") ? (
        <Link to="/h/$householdId/settings/export" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-primary underline">
          {t("core.settings.deleteExportLink")}
        </Link>
      ) : null}
      <Button variant="danger" className="self-start" onClick={start} data-testid="household-delete">
        {t("core.settings.deleteOpen")}
      </Button>
      <ConfirmDialog
        open={open}
        title={t("core.settings.deleteConfirm", { name: household.name })}
        confirmLabel={t("core.settings.deleteSubmit")}
        cancelLabel={t("common.cancel")}
        danger
        pending={busy}
        confirmDisabled={!ready}
        onCancel={close}
        onConfirm={() => void submit()}
      >
        <p>{t("core.settings.deleteBody")}</p>
        {others === undefined ? null : <p className="font-medium text-text">{t("core.settings.deletePeople", { count: others })}</p>}
        <p>{t("core.settings.deleteBackups")}</p>
        <form className="flex flex-col gap-3 text-text" onSubmit={(event) => void submit(event)} data-testid="household-delete-form">
          <TextField
            label={t("core.settings.deleteName")}
            hint={t("core.settings.deleteNameHint", { name: household.name })}
            name="confirm-household-name"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            disabled={busy}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          {proof.check.data ? <IdentityProofField proof={proof} disabled={busy} /> : <QueryNote query={proof.check} />}
          {failure ? (
            <p role="alert" className="text-danger" data-testid="household-delete-error">
              {failure}
            </p>
          ) : null}
        </form>
      </ConfirmDialog>
    </Card>
  );
}
