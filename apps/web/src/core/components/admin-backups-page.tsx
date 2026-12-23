import { useEffect, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "use-intl";
import { useAdminBackups, useRunAdminBackup } from "@fogarr/core/client";
import type { AdminBackup, AdminBackups } from "@fogarr/core/contract";
import { Button, Card, Icon } from "@/ui";
import { ErrorNote, QueryNote, RichText } from "./admin-parts";
import { formatBytes } from "./format-bytes";

/** Pasado este rato con la misma copia en marcha, la página deja de preguntar sola. */
export const BACKUP_POLL_LIMIT_MS = 10 * 60_000;

const DOCS_URL = "https://github.com/jrmougan/fogarr/blob/main/docs/instalacion.md#9-restaurar-una-copia";

function kindKey(kind: string): string {
  const known: Record<string, string> = { auto: "auto", web: "web", manual: "manual", "pre-migrate": "preMigrate" };
  return `core.admin.backups.kinds.${known[kind] ?? "unknown"}`;
}

/** Hora de un cron diario («0 3 * * *» → «03:00»), o `null` si es otra cosa. */
export function dailyTime(cron: string): string | null {
  const match = /^([0-5]?\d) ([01]?\d|2[0-3]) \* \* \*$/.exec(cron.trim());
  return match ? `${String(match[2]).padStart(2, "0")}:${String(match[1]).padStart(2, "0")}` : null;
}

function LastCard({ backups }: { backups: AdminBackups }) {
  const t = useTranslations();
  const format = useFormatter();
  const { last, schedule, timezone, keep } = backups;
  const time = schedule === null ? null : dailyTime(schedule);
  return (
    <Card title={t("core.admin.backups.lastTitle")}>
      {/* Siempre montado: un lector de pantalla anuncia cómo ha acabado la copia pedida. */}
      <output className="flex items-center gap-2" data-testid="admin-backup-last" data-ok={last ? String(last.ok) : "none"}>
        {last ? <Icon name={last.ok ? "CircleCheck" : "CircleX"} className={last.ok ? "shrink-0 text-success" : "shrink-0 text-danger"} /> : null}
        <span>
          {last ? t(last.ok ? "core.admin.backups.lastOk" : "core.admin.backups.lastFailed", { date: format.dateTime(new Date(last.at), { dateStyle: "long", timeStyle: "short" }) }) : t("core.admin.backups.lastNever")}
        </span>
      </output>
      {last && !last.ok ? (
        <>
          {last.error ? <p className="text-sm wrap-anywhere text-danger">{t("core.admin.backups.lastError", { error: last.error })}</p> : null}
          <p className="text-sm text-muted">
            <RichText id="core.admin.backups.lastErrorHint" />
          </p>
        </>
      ) : null}
      <h3 className="mt-2 text-sm font-semibold">{t("core.admin.backups.scheduleTitle")}</h3>
      <p className="text-sm text-muted" data-testid="admin-backup-schedule">
        {schedule === null ? (
          <RichText id="core.admin.backups.scheduleOff" />
        ) : time ? (
          t("core.admin.backups.scheduleDaily", { time, timezone })
        ) : (
          <RichText id="core.admin.backups.scheduleCron" values={{ cron: schedule, timezone }} />
        )}
      </p>
      {schedule === null ? null : <p className="text-sm text-muted">{t("core.admin.backups.keep", { count: keep })}</p>}
    </Card>
  );
}

function BackupItem({ backup }: { backup: AdminBackup }) {
  const t = useTranslations();
  const format = useFormatter();
  const locale = useLocale();
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-backup={backup.file} data-kind={backup.kind}>
      <span className="font-medium">{format.dateTime(new Date(backup.createdAt), { dateStyle: "medium", timeStyle: "short" })}</span>
      <span className="text-sm text-muted">
        {t("core.admin.backups.summary", { kind: t(kindKey(backup.kind)), size: formatBytes(locale, backup.sizeBytes), version: backup.version })}
        {backup.includesAttachments ? ` · ${t("core.admin.backups.withAttachments")}` : ""}
      </span>
      <code className="text-xs wrap-anywhere text-muted">{backup.file}</code>
    </li>
  );
}

/** Copias de seguridad (RF-NUC-133, `/admin/backups`): verlas y pedir una. Ni se descargan ni se restauran aquí. */
export function AdminBackupsPage() {
  const t = useTranslations();
  const run = useRunAdminBackup();
  // La copia que ya lleva demasiado: deja de sondearse, pero la siguiente se sondea igual.
  const [slow, setSlow] = useState<string | null>(null);
  const query = useAdminBackups({ giveUpOn: slow });
  const { data } = query;
  const pendingSince = data?.pending?.requestedAt ?? null;
  const isSlow = pendingSince !== null && slow === pendingSince;

  useEffect(() => {
    if (pendingSince === null) return;
    const timer = window.setTimeout(() => setSlow(pendingSince), BACKUP_POLL_LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, [pendingSince]);

  if (!data) return <QueryNote query={query} />;
  const latest = data.items[0]?.file;
  return (
    <div className="flex flex-col gap-4" data-testid="admin-backups">
      <LastCard backups={data} />
      <div className="flex flex-col items-start gap-2">
        {pendingSince === null ? (
          <Button disabled={run.isPending} onClick={() => run.mutate({})}>
            {t(run.isPending ? "core.admin.backups.requesting" : "core.admin.backups.run")}
          </Button>
        ) : null}
        <p className="text-sm text-muted" data-testid="admin-backup-keep">
          {t("core.admin.backups.webKeep", { count: data.webKeep })}
        </p>
        <output className="text-sm font-medium empty:hidden" data-testid="admin-backup-pending">
          {pendingSince === null ? null : t(isSlow ? "core.admin.backups.slow" : "core.admin.backups.pending")}
        </output>
        {isSlow ? (
          <Button variant="secondary" disabled={query.isFetching} onClick={() => void query.refetch()}>
            {t("core.admin.backups.refresh")}
          </Button>
        ) : null}
        {/* Con una en marcha, el aviso de arriba ya lo explica. */}
        {run.isError && pendingSince === null ? <ErrorNote error={run.error} testId="admin-backup-error" /> : null}
        {query.isError ? <ErrorNote error={query.error} /> : null}
      </div>
      <p className="rounded-card border border-border p-3 text-sm" data-testid="admin-backup-notice">
        <RichText id="core.admin.backups.notAttachments" />
      </p>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-muted">{t("core.admin.backups.listTitle")}</h2>
        {data.items.length === 0 ? <p className="text-sm text-muted">{t("core.admin.backups.empty")}</p> : null}
        <ul className="flex flex-col gap-2" data-testid="admin-backups-list">
          {data.items.map((backup) => (
            <BackupItem key={backup.file} backup={backup} />
          ))}
        </ul>
        <p className="text-sm text-muted">
          <RichText id="core.admin.backups.noDownload" />
        </p>
      </section>
      <Card title={t("core.admin.backups.restoreTitle")}>
        <p className="text-sm text-muted">{t(latest ? "core.admin.backups.restoreBody" : "core.admin.backups.restoreBodyEmpty")}</p>
        {latest ? (
          <pre className="rounded-card border border-border bg-background p-3 text-xs break-all whitespace-pre-wrap" data-testid="admin-backup-restore">
            {["docker compose stop app", `docker compose run --rm --no-deps --entrypoint fogarr app restore /data/backups/${latest}`, "docker compose up -d app"].join("\n")}
          </pre>
        ) : null}
        <a href={DOCS_URL} target="_blank" rel="noreferrer" className="flex min-h-11 items-center self-start text-sm text-primary underline">
          {t("core.admin.backups.restoreDocs")}
        </a>
      </Card>
    </div>
  );
}
