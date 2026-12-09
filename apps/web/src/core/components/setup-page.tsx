import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@fogarr/core/contract";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "@fogarr/core/i18n";
import { isModuleAllowed, type ModuleDescriptor, type ModuleId } from "@fogarr/core/kernel";
import { api, errorCode, errorStatus } from "@/core/api";
import { markSetupDone } from "@/core/auth";
import { getLocale } from "@/core/i18n";
import { Button, Card, CheckboxField, SelectField, TextField } from "@/ui";

const TOTAL_STEPS = 4;
/** Monedas habituales, por si el navegador no sabe enumerarlas (`Intl.supportedValuesOf`). */
const FALLBACK_CURRENCIES = ["EUR", "USD", "GBP", "CHF", "MXN", "ARS", "COP", "CLP", "BRL"];

function supportedValues(kind: "timeZone" | "currency", fallback: readonly string[]): string[] {
  try {
    const values = Intl.supportedValuesOf(kind);
    return values.length > 0 ? values : [...fallback];
  } catch {
    return [...fallback];
  }
}

function browserTimeZone(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Nombre de un idioma en ese mismo idioma («galego», «English»). */
function localeName(locale: Locale): string {
  try {
    return new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;
  } catch {
    return locale;
  }
}

interface SetupForm {
  name: string;
  email: string;
  password: string;
  householdName: string;
  timezone: string;
  currency: string;
  locale: Locale;
  modules: ModuleId[];
}

function Step({
  title,
  intro,
  children,
  onSubmit,
  onBack,
  submitLabel,
  pending = false,
}: {
  title: string;
  intro?: string;
  children: ReactNode;
  onSubmit(): void;
  onBack?: (() => void) | undefined;
  submitLabel: string;
  pending?: boolean;
}) {
  const t = useTranslations();
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!pending) onSubmit();
  }
  return (
    <Card>
      <h2 className="text-xl font-bold">{title}</h2>
      {intro ? <p className="text-sm text-muted">{intro}</p> : null}
      <form className="mt-2 flex flex-col gap-4" onSubmit={submit}>
        {children}
        <div className="flex justify-between gap-3">
          {onBack ? (
            <Button variant="secondary" onClick={onBack} disabled={pending}>
              {t("core.setup.previous")}
            </Button>
          ) : (
            <span />
          )}
          <Button type="submit" disabled={pending}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * Asistente de instalación (RF-NUC-02): cuenta → hogar → módulos → resumen. Nada se envía
 * hasta el último paso, que crea todo en una sola petición y deja la sesión abierta.
 */
export function SetupPage({ descriptors }: { descriptors: readonly ModuleDescriptor[] }) {
  const t = useTranslations();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const available = descriptors.filter((descriptor) => isModuleAllowed(descriptor, "HOME"));
  const [step, setStep] = useState(1);
  const [form, setForm] = useState<SetupForm>(() => {
    const zones = supportedValues("timeZone", ["UTC"]);
    const zone = browserTimeZone();
    return {
      name: "",
      email: "",
      password: "",
      householdName: t("core.setup.householdNameDefault"),
      timezone: zones.includes(zone) ? zone : "UTC",
      currency: "EUR",
      locale: LOCALES.includes(getLocale()) ? getLocale() : DEFAULT_LOCALE,
      modules: available.filter((descriptor) => descriptor.defaultEnabled.HOME).map((descriptor) => descriptor.id),
    };
  });
  const set = <K extends keyof SetupForm>(key: K, value: SetupForm[K]) => setForm((current) => ({ ...current, [key]: value }));
  const zones = [...new Set(["UTC", ...supportedValues("timeZone", ["UTC"])])];
  const currencies = supportedValues("currency", FALLBACK_CURRENCIES);

  const run = useMutation(
    api.core.setup.run.mutationOptions({
      onSuccess: async (output) => {
        markSetupDone({ queryClient, api });
        await navigate({ to: "/h/$householdId", params: { householdId: output.householdId }, replace: true });
      },
    }),
  );
  const alreadyDone = run.isError && (errorCode(run.error) === "SETUP_ALREADY_DONE" || errorStatus(run.error) === 404);
  const errorKey = !run.isError
    ? null
    : alreadyDone
      ? "core.setup.alreadyDone"
      : errorStatus(run.error) === 429
        ? "core.auth.tooManyAttempts"
        : errorStatus(run.error) === 400 || errorStatus(run.error) === 422
          ? "errors.VALIDATION_ERROR"
          : "core.server.unreachable";

  function finish(): void {
    run.mutate({
      name: form.name.trim(),
      email: form.email.trim(),
      password: form.password,
      household: { name: form.householdName.trim(), timezone: form.timezone, currency: form.currency, locale: form.locale },
      modules: form.modules,
    });
  }

  const next = () => setStep((current) => Math.min(TOTAL_STEPS, current + 1));
  const back = () => setStep((current) => Math.max(1, current - 1));
  const progressLabel = t("core.setup.progress", { step, total: TOTAL_STEPS });

  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col gap-4 p-6" data-testid="setup">
      <header className="flex flex-col gap-2">
        <p className="text-lg font-bold text-primary">{t("core.brand.name")}</p>
        <h1 className="text-2xl font-bold">{t("core.setup.title")}</h1>
        <p className="text-sm text-muted" data-testid="setup-progress">
          {progressLabel}
        </p>
        <progress className="h-2 w-full accent-primary" value={step} max={TOTAL_STEPS} aria-label={progressLabel} />
      </header>

      {step === 1 ? (
        <Step title={t("core.setup.accountTitle")} intro={t("core.setup.accountIntro")} onSubmit={next} submitLabel={t("core.setup.next")}>
          <TextField
            label={t("core.setup.name")}
            name="name"
            autoComplete="name"
            required
            maxLength={80}
            value={form.name}
            onChange={(event) => set("name", event.target.value)}
          />
          <TextField
            label={t("core.auth.email")}
            type="email"
            name="email"
            autoComplete="username"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            required
            maxLength={254}
            value={form.email}
            onChange={(event) => set("email", event.target.value)}
          />
          <TextField
            label={t("core.auth.password")}
            type="password"
            name="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            hint={t("core.setup.passwordHint", { min: PASSWORD_MIN_LENGTH })}
            value={form.password}
            onChange={(event) => set("password", event.target.value)}
          />
        </Step>
      ) : null}

      {step === 2 ? (
        <Step
          title={t("core.setup.householdTitle")}
          intro={t("core.setup.householdIntro")}
          onSubmit={next}
          onBack={back}
          submitLabel={t("core.setup.next")}
        >
          <TextField
            label={t("core.setup.householdName")}
            name="householdName"
            required
            maxLength={60}
            value={form.householdName}
            onChange={(event) => set("householdName", event.target.value)}
          />
          <SelectField
            label={t("core.setup.timezone")}
            name="timezone"
            value={form.timezone}
            onChange={(event) => set("timezone", event.target.value)}
            options={zones.map((zone) => ({ value: zone, label: zone.replaceAll("_", " ") }))}
          />
          <SelectField
            label={t("core.setup.currency")}
            name="currency"
            value={form.currency}
            onChange={(event) => set("currency", event.target.value)}
            options={[...new Set(["EUR", ...currencies])].map((currency) => ({ value: currency, label: currency }))}
          />
          <SelectField
            label={t("core.setup.locale")}
            name="locale"
            value={form.locale}
            onChange={(event) => set("locale", event.target.value as Locale)}
            options={LOCALES.map((locale) => ({ value: locale, label: localeName(locale) }))}
          />
        </Step>
      ) : null}

      {step === 3 ? (
        <Step
          title={t("core.setup.modulesTitle")}
          intro={t("core.setup.modulesIntro")}
          onSubmit={next}
          onBack={back}
          submitLabel={t("core.setup.next")}
        >
          {available.map((descriptor) => (
            <CheckboxField
              key={descriptor.id}
              name={`module-${descriptor.id}`}
              label={t(descriptor.nameKey)}
              description={t(descriptor.descriptionKey)}
              checked={form.modules.includes(descriptor.id)}
              onChange={(event) =>
                set(
                  "modules",
                  event.target.checked ? [...form.modules, descriptor.id] : form.modules.filter((id) => id !== descriptor.id),
                )
              }
            />
          ))}
        </Step>
      ) : null}

      {step === TOTAL_STEPS ? (
        <Step
          title={t("core.setup.summaryTitle")}
          onSubmit={finish}
          onBack={back}
          submitLabel={run.isPending ? t("core.setup.finishing") : t("core.setup.finish")}
          pending={run.isPending || run.isSuccess}
        >
          <dl className="flex flex-col gap-3" data-testid="setup-summary">
            <SummaryRow label={t("core.setup.summaryAccount")}>
              {form.name} · {form.email}
            </SummaryRow>
            <SummaryRow label={t("core.setup.summaryHousehold")}>
              {form.householdName} · {form.timezone.replaceAll("_", " ")} · {form.currency} · {localeName(form.locale)}
            </SummaryRow>
            <SummaryRow label={t("core.setup.summaryModules")}>
              {form.modules.length > 0
                ? available
                    .filter((descriptor) => form.modules.includes(descriptor.id))
                    .map((descriptor) => t(descriptor.nameKey))
                    .join(", ")
                : t("core.setup.summaryNoModules")}
            </SummaryRow>
          </dl>
          <section className="flex flex-col gap-1 text-sm">
            <h3 className="font-semibold">{t("core.setup.appTitle")}</h3>
            <p className="text-muted">{t("core.setup.appBody")}</p>
          </section>
          <section className="flex flex-col gap-1 text-sm">
            <h3 className="font-semibold">{t("core.setup.pushTitle")}</h3>
            <p className="text-muted">{t("core.setup.pushBody")}</p>
          </section>
          {errorKey ? (
            <p role="alert" className="text-sm text-danger" data-testid="setup-error">
              {t(errorKey)}
            </p>
          ) : null}
          {alreadyDone ? (
            <Button asChild variant="secondary">
              <Link to="/login">{t("core.setup.goToSignIn")}</Link>
            </Button>
          ) : null}
        </Step>
      ) : null}
    </main>
  );
}
