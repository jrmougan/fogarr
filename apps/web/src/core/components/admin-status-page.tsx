import { useFormatter, useLocale, useTranslations } from "use-intl";
import { useInstanceStatus, useSendTestMail } from "@fogarr/core/client";
import { isKnownValue, MAIL_ERROR_CODES, type InstanceStatus } from "@fogarr/core/contract";
import { STATUS_CHECK_IDS, STATUS_LEVELS, STATUS_REASONS } from "@fogarr/core/kernel";
import { retryAfterMinutes } from "@/core/api";
import { Button, Card, cn, Icon } from "@/ui";
import { ErrorNote, Fact, QueryNote, RichText } from "./admin-parts";
import { formatBytes } from "./format-bytes";

type Check = InstanceStatus["checks"][number];

const LEVEL_ICONS = { ok: "CircleCheck", info: "Info", warning: "TriangleAlert", error: "CircleX", unknown: "CircleAlert" } as const;
const LEVEL_CLASSES = { ok: "text-success", info: "text-muted", warning: "text-primary", error: "text-danger", unknown: "text-muted" } as const;

/** Por qué no sale el correo; un código de un servidor más nuevo se explica como un error inesperado. */
function useMailErrorText(): (code: unknown) => string {
  const t = useTranslations();
  return (code) => t(`core.admin.status.mailErrors.${typeof code === "string" && isKnownValue(MAIL_ERROR_CODES, code) ? code : "UNEXPECTED"}`);
}

/** Instantes y tamaños de `params`, legibles. Lo que falte tiene un texto: un mensaje nunca se queda sin su valor. */
function useReasonValues(): (check: Check) => Record<string, string | number> {
  const t = useTranslations();
  const format = useFormatter();
  const locale = useLocale();
  const mailError = useMailErrorText();
  return (check) => {
    const values: Record<string, string | number> = { reason: check.reason };
    for (const name of ["failedAt", "sentAt", "error", "file", "providers", "version", "apiRevision", "workerVersion", "serverVersion", "freeBytes", "totalBytes", "sizeBytes"]) values[name] = "—";
    for (const name of ["lastSeenAt", "lastBackupAt"]) values[name] = t("core.admin.status.never");
    for (const [name, value] of Object.entries(check.params)) {
      if (name.endsWith("At") && !Number.isNaN(new Date(value).getTime())) values[name] = format.dateTime(new Date(value), { dateStyle: "medium", timeStyle: "short" });
      else if (name.endsWith("Bytes") && typeof value === "number") values[name] = formatBytes(locale, value);
      // Como texto: una revisión o una versión numérica no lleva separador de miles.
      else if (value !== "") values[name] = String(value);
    }
    if (check.reason === "mailFailing") values["error"] = mailError(check.params["code"]);
    return values;
  };
}

function CheckItem({ check }: { check: Check }) {
  const t = useTranslations();
  const valuesOf = useReasonValues();
  const level = isKnownValue(STATUS_LEVELS, check.level) ? check.level : "unknown";
  const id = isKnownValue(STATUS_CHECK_IDS, check.id) ? check.id : "unknown";
  const reason = isKnownValue(STATUS_REASONS, check.reason) ? check.reason : "unknown";
  const text = `core.admin.status.reasons.${reason}`;
  const values = valuesOf(check);
  return (
    <li className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4" data-check={check.id} data-level={check.level}>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="text-muted">{t(`core.admin.status.checks.${id}`)}</span>
        <span className={cn("flex items-center gap-1 font-medium", LEVEL_CLASSES[level])}>
          <Icon name={LEVEL_ICONS[level]} size={18} />
          {t(`core.admin.status.levels.${level}`)}
        </span>
      </p>
      <h3 className="font-semibold">
        <RichText id={`${text}.title`} values={values} />
      </h3>
      <p className="text-sm wrap-anywhere text-muted">
        <RichText id={`${text}.body`} values={values} />
      </p>
      {t.has(`${text}.action`) ? (
        <p className="text-sm wrap-anywhere">
          <span className="font-medium">{t("core.admin.status.whatToDo")}:</span> <RichText id={`${text}.action`} values={values} />
        </p>
      ) : null}
    </li>
  );
}

function StorageCard({ storage }: { storage: InstanceStatus["storage"] }) {
  const t = useTranslations();
  const locale = useLocale();
  const size = (bytes: number | null) => (bytes === null ? t("core.admin.status.storage.unknown") : formatBytes(locale, bytes));
  return (
    <Card title={t("core.admin.status.storage.title")}>
      <dl data-testid="admin-storage">
        <Fact label={t("core.admin.status.storage.free")}>
          {storage.freeBytes !== null && storage.totalBytes !== null
            ? t("core.admin.status.storage.freeOf", { free: size(storage.freeBytes), total: size(storage.totalBytes) })
            : size(storage.freeBytes)}
        </Fact>
        <Fact label={t("core.admin.status.storage.attachments")}>{size(storage.attachmentBytes)}</Fact>
        <Fact label={t("core.admin.status.storage.backups")}>{size(storage.backupBytes)}</Fact>
        <Fact label={t("core.admin.status.storage.database")}>{size(storage.databaseBytes)}</Fact>
      </dl>
    </Card>
  );
}

/** Envío de prueba (RF-NUC-05): siempre a la dirección de quien lo pide. */
function MailTestCard() {
  const t = useTranslations();
  const test = useSendTestMail();
  const mailError = useMailErrorText();
  const { data } = test;
  const wait = retryAfterMinutes(test.error);
  return (
    <Card title={t("core.admin.status.mailTest.title")}>
      <p className="text-sm text-muted">{t("core.admin.status.mailTest.intro")}</p>
      <Button variant="secondary" className="self-start" disabled={test.isPending} onClick={() => test.mutate({})} data-testid="admin-mail-test">
        {t(test.isPending ? "core.admin.status.mailTest.sending" : "core.admin.status.mailTest.send")}
      </Button>
      <output className="text-sm wrap-anywhere" data-testid="admin-mail-test-sent">
        {data?.sent ? t("core.admin.status.mailTest.sent", { to: data.to }) : ""}
      </output>
      {data && !data.sent ? (
        <p role="alert" className="text-sm wrap-anywhere text-danger" data-testid="admin-mail-test-failed">
          {t("core.admin.status.mailTest.failed", { to: data.to, error: mailError(data.error) })}
        </p>
      ) : null}
      {wait !== null ? (
        <p role="alert" className="text-sm text-danger">
          {t("core.admin.status.mailTest.wait", { minutes: wait })}
        </p>
      ) : test.isError ? (
        <ErrorNote error={test.error} />
      ) : null}
    </Card>
  );
}

function CheckList({ title, checks }: { title: string; checks: readonly Check[] }) {
  if (checks.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-muted">{title}</h2>
      <ul className="flex flex-col gap-2">
        {checks.map((check) => (
          <CheckItem key={`${check.id}:${check.reason}`} check={check} />
        ))}
      </ul>
    </section>
  );
}

/** Estado del sistema (RF-NUC-05, `/admin/status`): lo que hay que revisar, primero y con qué hacer. */
export function AdminStatusPage() {
  const t = useTranslations();
  const format = useFormatter();
  const query = useInstanceStatus();
  const { data } = query;
  if (!data) return <QueryNote query={query} />;
  // Lo peor, arriba. Un nivel que esta web no conoce no cuenta como problema, pero se ve.
  const problems = [...data.checks.filter((check) => check.level === "error"), ...data.checks.filter((check) => check.level === "warning")];
  const sendsMail = data.checks.some((check) => check.id === "mail" && check.reason !== "mailUnavailable");
  const rest = data.checks.filter((check) => !problems.includes(check));
  return (
    <div className="flex flex-col gap-4" data-testid="admin-status">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col">
          <output className="flex items-center gap-2 text-lg font-semibold" data-testid="admin-status-summary">
            <Icon name={problems.length > 0 ? "TriangleAlert" : "CircleCheck"} className={problems.length > 0 ? "text-primary" : "text-success"} />
            {problems.length > 0 ? t("core.admin.status.summaryProblems", { count: problems.length }) : t("core.admin.status.summaryOk")}
          </output>
          <p className="text-sm text-muted">{t("core.admin.status.checkedAt", { date: format.dateTime(new Date(data.checkedAt), { dateStyle: "medium", timeStyle: "medium" }) })}</p>
        </div>
        <Button variant="secondary" disabled={query.isFetching} onClick={() => void query.refetch()}>
          {t(query.isFetching ? "core.admin.status.refreshing" : "core.admin.status.refresh")}
        </Button>
      </div>
      {query.isError ? <ErrorNote error={query.error} /> : null}
      <CheckList title={t("core.admin.status.problems")} checks={problems} />
      {sendsMail ? <MailTestCard /> : null}
      <CheckList title={t("core.admin.status.rest")} checks={rest} />
      <StorageCard storage={data.storage} />
    </div>
  );
}
