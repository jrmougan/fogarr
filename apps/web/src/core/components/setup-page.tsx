import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@fogarr/core/contract";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "@fogarr/core/i18n";
import { isModuleAllowed, type ModuleDescriptor, type ModuleId } from "@fogarr/core/kernel";
import { api, errorCode, errorStatus, failureText } from "@/core/api";
import { markSetupDone } from "@/core/auth";
import { getLocale } from "@/core/i18n";
import { Button, Card, CheckboxField, ProgressBar, SelectField, TextField } from "@/ui";
import { browserTimeZone, FALLBACK_CURRENCIES, localeName, supportedValues } from "./intl-options";

const TOTAL_STEPS = 4;
/** La línea que escribe el servidor al arrancar (`setupCodeNotice`). No es un texto: es una orden. */
const SHOW_TOKEN_COMMAND = 'docker compose logs app | grep "Código de instalación"';

interface SetupForm {
  setupToken: string;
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
 * hasta el último paso, que crea todo en una sola petición y deja la sesión abierta. Si el
 * servidor pide código de instalación (RF-NUC-03), se comprueba al salir del primer paso; si deja de
 * valer después, el último paso devuelve a él sin perder lo rellenado.
 */
export function SetupPage({ descriptors, tokenRequired }: { descriptors: readonly ModuleDescriptor[]; tokenRequired: boolean }) {
  const t = useTranslations();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const available = descriptors.filter((descriptor) => isModuleAllowed(descriptor, "HOME"));
  const [step, setStep] = useState(1);
  // También con un código añadido al servidor después de abrir esta página: lo dice su 403.
  const [askToken, setAskToken] = useState(tokenRequired);
  const [tokenRejected, setTokenRejected] = useState(false);
  const tokenField = useRef<HTMLInputElement>(null);
  // Al volver desde el resumen, el foco va a lo que hay que corregir.
  useEffect(() => {
    if (tokenRejected && step === 1) tokenField.current?.focus();
  }, [tokenRejected, step]);
  const [form, setForm] = useState<SetupForm>(() => {
    const zones = supportedValues("timeZone", ["UTC"]);
    const zone = browserTimeZone();
    return {
      setupToken: "",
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

  function rejectToken(): void {
    setAskToken(true);
    setTokenRejected(true);
    setStep(1);
  }
  const check = useMutation(
    api.core.setup.checkCode.mutationOptions({
      onSuccess: () => setStep(2),
      onError: (error) => {
        if (errorCode(error) === "SETUP_TOKEN_REQUIRED") rejectToken();
      },
    }),
  );
  const run = useMutation(
    api.core.setup.run.mutationOptions({
      onSuccess: async (output) => {
        markSetupDone({ queryClient, api });
        await navigate({ to: "/h/$householdId", params: { householdId: output.householdId }, replace: true });
      },
      onError: (error) => {
        if (errorCode(error) === "SETUP_TOKEN_REQUIRED") rejectToken();
      },
    }),
  );
  const failure = step === 1 ? check.error : run.error;
  const alreadyDone = failure !== null && (errorCode(failure) === "SETUP_ALREADY_DONE" || errorStatus(failure) === 404);
  // El del código se enseña junto a su campo, en el primer paso.
  const known = failure === null || errorCode(failure) === "SETUP_TOKEN_REQUIRED"
    ? null
    : alreadyDone
      ? "core.setup.alreadyDone"
      : errorStatus(failure) === 429
        ? "core.auth.tooManyAttempts"
        : errorStatus(failure) === 400 || errorStatus(failure) === 422
          ? "errors.VALIDATION_ERROR"
          : null;

  // Lo demás (sin conexión, un fallo del servidor, otra dirección) lo explica `failureText`.
  const errorMessage = failure === null || errorCode(failure) === "SETUP_TOKEN_REQUIRED" ? null : known ? t(known) : failureText(failure, t);

  const problem = errorMessage ? (
    <>
      <p role="alert" className="text-sm text-danger" data-testid="setup-error">
        {errorMessage}
      </p>
      {alreadyDone ? (
        <Button asChild variant="secondary">
          <Link to="/login">{t("core.setup.goToSignIn")}</Link>
        </Button>
      ) : null}
    </>
  ) : null;

  /** Con código, el primer paso no se deja atrás hasta que el servidor lo da por bueno. */
  function finishAccount(): void {
    if (askToken) check.mutate({ setupToken: form.setupToken.trim() });
    else next();
  }

  function finish(): void {
    run.mutate({
      name: form.name.trim(),
      email: form.email.trim(),
      password: form.password,
      household: { name: form.householdName.trim(), timezone: form.timezone, currency: form.currency, locale: form.locale },
      modules: form.modules,
      ...(askToken ? { setupToken: form.setupToken.trim() } : {}),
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
        <ProgressBar value={step} max={TOTAL_STEPS} aria-label={progressLabel} />
      </header>

      {step === 1 ? (
        <Step title={t("core.setup.accountTitle")} intro={t("core.setup.accountIntro")} onSubmit={finishAccount} submitLabel={check.isPending ? t("core.setup.checkingToken") : t("core.setup.next")} pending={check.isPending}>
          {askToken ? (
            <div className="flex flex-col gap-2">
              <TextField
                label={t("core.setup.token")}
                name="setupToken"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={256}
                hint={t("core.setup.tokenHint")}
                error={tokenRejected ? t("errors.SETUP_TOKEN_REQUIRED") : undefined}
                ref={tokenField}
                value={form.setupToken}
                onChange={(event) => {
                  setTokenRejected(false);
                  set("setupToken", event.target.value);
                }}
              />
              <code className="rounded-card border border-border bg-background p-3 text-sm break-all">{SHOW_TOKEN_COMMAND}</code>
            </div>
          ) : null}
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
          {problem}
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
          {problem}
        </Step>
      ) : null}
    </main>
  );
}
