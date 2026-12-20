import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useCalendarFeeds, useCreateCalendarFeed, useRevokeCalendarFeed } from "@fogarr/core/client";
import type { CalendarFeed, CalendarFeedCreated } from "@fogarr/core/contract";
import { CALENDAR_FEED_NAME_MAX_LENGTH, type CalendarSource } from "@fogarr/core/kernel";
import { errorCode, errorStatus, errorText } from "@/core/api";
import type { HouseholdView, WebRegistry } from "@/core/household";
import { Button, Card, CheckboxField, ConfirmDialog, Icon, TextField } from "@/ui";
import { useSourceName } from "./calendar-entry-row";
import { calendarSources, type CalendarSourceInfo } from "./calendar-sources";

/** Texto de un fallo al crear o revocar: el límite y la falta de sesión web con el suyo. */
function useFeedErrorText(): (error: unknown) => string {
  const t = useTranslations();
  return (error) => {
    if (errorCode(error) === "CALENDAR_FEED_LIMIT") return t("errors.CALENDAR_FEED_LIMIT");
    if (errorStatus(error) === 403) return t("core.calendar.feeds.webOnly");
    return errorText(error) ?? t("core.server.unreachable");
  };
}

function CreateFeedForm({ householdId, sources, onCreated }: { householdId: string; sources: readonly CalendarSourceInfo[]; onCreated(created: CalendarFeedCreated): void }) {
  const t = useTranslations();
  const create = useCreateCalendarFeed();
  const errorFor = useFeedErrorText();
  const [name, setName] = useState("");
  const [modules, setModules] = useState<CalendarSource[]>([]);
  const [onlyMine, setOnlyMine] = useState(false);
  const [includeAmounts, setIncludeAmounts] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (create.isPending) return;
    create.mutate(
      { householdId, name, onlyMine, includeAmounts, ...(modules.length > 0 ? { modules } : {}) },
      {
        onSuccess: (created) => {
          setName("");
          setModules([]);
          setOnlyMine(false);
          setIncludeAmounts(false);
          onCreated(created);
        },
      },
    );
  }

  return (
    <Card title={t("core.calendar.feeds.createTitle")}>
      <form className="flex flex-col gap-3" onSubmit={submit} data-testid="calendar-feed-form">
        <TextField
          label={t("core.calendar.feeds.name")}
          hint={t("core.calendar.feeds.nameHint")}
          name="calendar-feed-name"
          required
          maxLength={CALENDAR_FEED_NAME_MAX_LENGTH}
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t("core.calendar.feeds.sources")}</legend>
          <p className="text-sm text-muted">{t("core.calendar.feeds.sourcesHint")}</p>
          {sources.map((source) => (
            <CheckboxField
              key={source.id}
              label={t(source.nameKey)}
              checked={modules.includes(source.id)}
              onChange={(event) => setModules((current) => (event.target.checked ? [...current, source.id] : current.filter((item) => item !== source.id)))}
              data-source={source.id}
            />
          ))}
        </fieldset>
        <CheckboxField label={t("core.calendar.feeds.onlyMine")} description={t("core.calendar.feeds.onlyMineHint")} checked={onlyMine} onChange={(event) => setOnlyMine(event.target.checked)} />
        <CheckboxField
          label={t("core.calendar.feeds.includeAmounts")}
          description={t("core.calendar.feeds.includeAmountsHint")}
          checked={includeAmounts}
          onChange={(event) => setIncludeAmounts(event.target.checked)}
        />
        {create.isError ? (
          <p role="alert" className="text-sm text-danger" data-testid="calendar-feed-create-error">
            {errorFor(create.error)}
          </p>
        ) : null}
        <Button type="submit" className="self-start" disabled={create.isPending}>
          {create.isPending ? t("core.calendar.feeds.creating") : t("core.calendar.feeds.create")}
        </Button>
      </form>
    </Card>
  );
}

/**
 * El feed recién creado: su URL solo se ve AHORA (RF-NUC-105). Vive en el estado de la
 * pantalla; al pulsar «Ya lo he guardado» (o al salir) desaparece del navegador.
 */
function CreatedFeed({ created, onDone }: { created: CalendarFeedCreated; onDone(): void }) {
  const t = useTranslations();
  const [copied, setCopied] = useState(false);
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
    } catch {
      setCopied(false); // sin permiso de portapapeles: el enlace se puede seleccionar a mano
    }
  }
  return (
    <Card title={t("core.calendar.feeds.createdTitle", { name: created.feed.name })}>
      <div className="flex flex-col gap-3" data-testid="calendar-feed-created">
        <p className="text-sm text-muted">{t("core.calendar.feeds.createdOnce")}</p>
        <TextField
          label={t("core.calendar.feeds.url")}
          value={created.url}
          readOnly
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => event.target.select()}
          data-testid="calendar-feed-url"
        />
        <p className="rounded-card border border-danger p-3 text-sm" data-testid="calendar-feed-warning">
          {t("core.calendar.feeds.warning")}
        </p>
        <section className="flex flex-col gap-1" aria-labelledby="calendar-feed-howto">
          <h3 id="calendar-feed-howto" className="text-sm font-semibold">
            {t("core.calendar.feeds.howTo")}
          </h3>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted">
            <li>{t("core.calendar.feeds.howToGoogle")}</li>
            <li>{t("core.calendar.feeds.howToApple")}</li>
            <li>{t("core.calendar.feeds.howToOther")}</li>
          </ul>
        </section>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" onClick={() => void copy()}>
            {t("core.calendar.feeds.copy")}
          </Button>
          <Button onClick={onDone} data-testid="calendar-feed-done">
            {t("core.calendar.feeds.done")}
          </Button>
          <output className="text-sm text-muted">{copied ? t("core.calendar.feeds.copied") : ""}</output>
        </div>
      </div>
    </Card>
  );
}

function FeedItem({ feed, sourceName, onRevoke }: { feed: CalendarFeed; sourceName(moduleId: string): string; onRevoke(feed: CalendarFeed): void }) {
  const t = useTranslations();
  const format = useFormatter();
  const traits = [
    feed.modules ? t("core.calendar.feeds.sourcesOf", { sources: format.list(feed.modules.map(sourceName)) }) : t("core.calendar.feeds.allSources"),
    ...(feed.onlyMine ? [t("core.calendar.feeds.onlyMine")] : []),
    ...(feed.includeAmounts ? [t("core.calendar.feeds.withAmounts")] : []),
  ];
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-testid="calendar-feed" data-feed={feed.id} data-name={feed.name}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium break-words">
          {feed.name} · <code data-testid="calendar-feed-prefix">{feed.tokenPrefix}…</code>
        </span>
        <span className="text-sm text-muted">{traits.join(" · ")}</span>
        <span className="text-sm text-muted">
          {[
            t("core.calendar.feeds.createdOn", { date: format.dateTime(new Date(feed.createdAt), { dateStyle: "medium" }) }),
            feed.lastAccessedAt
              ? t("core.calendar.feeds.lastAccess", { date: format.dateTime(new Date(feed.lastAccessedAt), { dateStyle: "medium", timeStyle: "short" }) })
              : t("core.calendar.feeds.neverAccessed"),
          ].join(" · ")}
        </span>
      </span>
      <Button variant="secondary" onClick={() => onRevoke(feed)} aria-label={t("core.calendar.feeds.revokeOf", { name: feed.name })} data-testid="calendar-feed-revoke">
        <Icon name="Trash2" />
        {t("core.calendar.feeds.revoke")}
      </Button>
    </li>
  );
}

/**
 * Ajustes del hogar → Calendario (`/h/{id}/settings/calendar`, RF-NUC-105, solo web): mis
 * calendarios suscritos (feeds ICS) en este hogar, crear uno y ver su URL una sola vez, y
 * revocarlos.
 */
export function SettingsCalendarPage({ household, registry }: { household: HouseholdView; registry: Pick<WebRegistry, "descriptors"> }) {
  const t = useTranslations();
  const sources = calendarSources(household, registry);
  const sourceName = useSourceName(sources);
  const feeds = useCalendarFeeds(household.id);
  const revoke = useRevokeCalendarFeed();
  const errorFor = useFeedErrorText();
  const [created, setCreated] = useState<CalendarFeedCreated | null>(null);
  const [target, setTarget] = useState<CalendarFeed | null>(null);
  const items = feeds.data?.items ?? [];

  function closeRevoke(): void {
    setTarget(null);
    revoke.reset();
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="settings-calendar">
      <h2 className="text-lg font-semibold">{t("core.calendar.feeds.title")}</h2>
      <p className="text-sm text-muted">{t("core.calendar.feeds.intro")}</p>
      {created ? (
        <CreatedFeed key={created.feed.id} created={created} onDone={() => setCreated(null)} />
      ) : (
        <CreateFeedForm householdId={household.id} sources={sources} onCreated={setCreated} />
      )}
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-muted">{t("core.calendar.feeds.listTitle")}</h3>
        {feeds.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {feeds.isError ? (
          <>
            <p role="alert" className="text-sm text-danger">
              {t("core.calendar.feeds.loadError")}
            </p>
            <Button variant="secondary" className="self-start" onClick={() => void feeds.refetch()}>
              {t("common.retry")}
            </Button>
          </>
        ) : null}
        {feeds.isSuccess && items.length === 0 ? (
          <p className="text-sm text-muted" data-testid="calendar-feeds-empty">
            {t("core.calendar.feeds.empty")}
          </p>
        ) : null}
        <ul className="flex flex-col gap-2" data-testid="calendar-feeds">
          {items.map((feed) => (
            <FeedItem key={feed.id} feed={feed} sourceName={sourceName} onRevoke={setTarget} />
          ))}
        </ul>
      </section>
      <ConfirmDialog
        open={target !== null}
        title={t("core.calendar.feeds.revokeTitle", { name: target?.name ?? "" })}
        confirmLabel={t("core.calendar.feeds.revoke")}
        cancelLabel={t("common.cancel")}
        danger
        pending={revoke.isPending}
        onCancel={closeRevoke}
        onConfirm={() => {
          if (target) revoke.mutate({ householdId: household.id, feedId: target.id }, { onSuccess: closeRevoke });
        }}
      >
        <p>{t("core.calendar.feeds.revokeBody")}</p>
        {revoke.isError ? (
          <p role="alert" className="text-danger">
            {errorFor(revoke.error)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
