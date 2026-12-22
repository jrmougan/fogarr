import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateHousehold } from "@fogarr/core/client";
import { errorText } from "@/core/api";
import { Button, Card, SelectField, TextField } from "@/ui";
import { AppHeader } from "./app-header";
import { browserTimeZone, timeZoneOptions } from "./intl-options";
import { OfflineBanner } from "./offline-banner";

// Los hogares efímeros están aplazados (docs/decisiones/0008): la web no los ofrece.
const TYPES = ["HOME", "GROUP"] as const;

function CreateForm() {
  const t = useTranslations();
  const navigate = useNavigate();
  const create = useCreateHousehold();
  const [name, setName] = useState("");
  const [type, setType] = useState<(typeof TYPES)[number]>("HOME");
  const [timezone, setTimezone] = useState(browserTimeZone);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (create.isPending) return;
    create.mutate(
      { name: name.trim(), type, timezone },
      { onSuccess: (household) => void navigate({ to: "/h/$householdId", params: { householdId: household.id } }) },
    );
  }

  return (
    <Card>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <TextField label={t("core.settings.householdName")} value={name} onChange={(event) => setName(event.target.value)} required maxLength={60} />
        <SelectField
          label={t("core.household.typeLabel")}
          value={type}
          onChange={(event) => setType(event.target.value as (typeof TYPES)[number])}
          options={TYPES.map((value) => ({ value, label: t(`core.household.type.${value}`) }))}
          hint={t(`core.household.typeHint.${type}`)}
        />
        <SelectField label={t("core.settings.timezone")} value={timezone} onChange={(event) => setTimezone(event.target.value)} options={timeZoneOptions(timezone)} />
        {create.isError ? (
          <p role="alert" className="text-sm text-danger">
            {errorText(create.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
        <div className="flex justify-between gap-3">
          <Button asChild variant="secondary">
            <Link to="/households">{t("common.cancel")}</Link>
          </Button>
          <Button type="submit" disabled={create.isPending || name.trim().length === 0}>
            {create.isPending ? t("core.household.creating") : t("core.household.create")}
          </Button>
        </div>
      </form>
    </Card>
  );
}

/**
 * Crear un hogar (RF-NUC-21): quien lo crea queda como propietario y entra en él. Si la instalación
 * lo reserva a quien administra (RF-NUC-22), la página lo explica en vez de ofrecer el formulario.
 */
export function HouseholdCreatePage({ canCreate }: { canCreate: boolean }) {
  const t = useTranslations();
  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
      <OfflineBanner />
      <AppHeader />
      <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4" data-testid="household-create">
        <header className="flex flex-col gap-1">
          <h1 className="text-xl font-bold">{t("core.household.createTitle")}</h1>
          <p className="text-sm text-muted" data-testid="household-create-intro">
            {t(canCreate ? "core.household.createIntro" : "core.household.createNotAllowed")}
          </p>
        </header>
        {canCreate ? (
          <CreateForm />
        ) : (
          <Button asChild variant="secondary" className="self-start">
            <Link to="/households">{t("core.household.backToHouseholds")}</Link>
          </Button>
        )}
      </main>
    </div>
  );
}
