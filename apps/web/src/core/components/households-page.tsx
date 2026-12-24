import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useHouseholdRemovals, useHouseholds, useRestoreHousehold } from "@fogarr/core/client";
import type { HouseholdPendingRemoval, HouseholdSummary } from "@fogarr/core/contract";
import { parseInviteToken } from "@fogarr/core/kernel";
import { failureText } from "@/core/api";
import { Button, Card, Icon, TextField } from "@/ui";
import { AppHeader } from "./app-header";
import { OfflineBanner } from "./offline-banner";

function HouseholdList({ title, items, testId }: { title: string; items: readonly HouseholdSummary[]; testId: string }) {
  const t = useTranslations();
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-muted">{title}</h2>
      <ul className="flex flex-col gap-2" data-testid={testId}>
        {items.map((household) => (
          <li key={household.id}>
            <Link
              to="/h/$householdId"
              params={{ householdId: household.id }}
              className="flex min-h-11 items-center gap-3 rounded-card border border-border bg-surface p-3 hover:bg-background"
            >
              <span aria-hidden="true" className="text-xl">
                {household.icon ?? <Icon name="House" />}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-2 font-medium">
                  <span className="min-w-0 wrap-anywhere">{household.name}</span>
                  {household.hasUnreadNotifications ? (
                    <span className="size-2 shrink-0 rounded-full bg-danger" title={t("core.notifications.householdUnread")} data-testid="household-unread">
                      <span className="sr-only">{t("core.notifications.householdUnread")}</span>
                    </span>
                  ) : null}
                </span>
                <span className="text-sm text-muted">
                  {t(`core.household.type.${household.type}`)} · {t("core.household.memberCount", { count: household.memberCount })} ·{" "}
                  {t(`core.member.roles.${household.role}`)}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PendingRemoval({ household, onRestored }: { household: HouseholdPendingRemoval; onRestored(name: string): void }) {
  const t = useTranslations();
  const format = useFormatter();
  const restore = useRestoreHousehold();
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-card border border-border bg-surface p-3" data-removal={household.id}>
      <span aria-hidden="true" className="text-xl">
        {household.icon ?? <Icon name="House" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium wrap-anywhere">{household.name}</span>
        <span className="text-sm text-danger">{t("core.household.removalDue", { date: format.dateTime(new Date(household.dueAt), { dateStyle: "long", timeStyle: "short" }) })}</span>
        {restore.isError ? (
          <span role="alert" className="text-sm text-danger">
            {failureText(restore.error, t)}
          </span>
        ) : null}
      </span>
      <Button
        variant="secondary"
        disabled={restore.isPending}
        aria-label={t("core.household.restoreOf", { name: household.name })}
        onClick={() => {
          // Con la promesa y no con el `onSuccess` de `mutate`: al refrescarse la lista esta fila desaparece, y entonces
          // ese aviso no llega. Si falla, lo enseña `restore.isError`.
          restore.mutateAsync({ targetHouseholdId: household.id }).then(
            () => onRestored(household.name),
            () => undefined,
          );
        }}
      >
        {t("core.household.restore")}
      </Button>
    </li>
  );
}

/** Los hogares propios que se van a borrar (RF-NUC-28): cerrados para todos; aquí se recuperan. */
function PendingRemovals() {
  const t = useTranslations();
  const { data, isError, error, refetch } = useHouseholdRemovals();
  const [restored, setRestored] = useState<string | null>(null);
  const items = data?.items ?? [];
  return (
    <>
      <output className={restored === null ? "sr-only" : "text-sm"} data-testid="household-restored">
        {restored === null ? "" : t("core.household.restored", { name: restored })}
      </output>
      {isError ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm text-danger">
            {t("core.household.removalFailed")} {failureText(error, t)}
          </p>
          <Button variant="secondary" onClick={() => void refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      {items.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-muted">{t("core.household.removalSection")}</h2>
          <p className="text-sm text-muted">{t("core.household.removalIntro")}</p>
          <ul className="flex flex-col gap-2" data-testid="households-removal">
            {items.map((household) => (
              <PendingRemoval key={household.id} household={household} onRestored={setRestored} />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

/** «Tengo una invitación» (RF-NUC-23): se pega el enlace o el código y se abre su página. */
function InviteEntry() {
  const t = useTranslations();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [malformed, setMalformed] = useState(false);
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const token = parseInviteToken(text);
    setMalformed(token === null);
    if (token) void navigate({ to: "/i/$token", params: { token } });
  }
  return (
    <Card title={t("core.household.haveInvite")}>
      <form className="flex flex-col gap-3" onSubmit={submit} data-testid="invite-entry">
        <TextField label={t("core.household.inviteField")} value={text} onChange={(event) => setText(event.target.value)} required autoComplete="off" spellCheck={false} />
        {malformed ? (
          <p role="alert" className="text-sm text-danger">
            {t("core.household.inviteMalformed")}
          </p>
        ) : null}
        <Button type="submit" variant="secondary" className="self-start">
          {t("core.household.inviteOpen")}
        </Button>
      </form>
    </Card>
  );
}

/**
 * Selector de hogares (RF-NUC-23): los hogares en los que el usuario es miembro activo,
 * con los archivados y los propios que se van a borrar aparte, la entrada para crear uno (si la instalación se lo permite, RF-NUC-22) y «Tengo una invitación».
 */
export function HouseholdsPage({ canCreate }: { canCreate: boolean }) {
  const t = useTranslations();
  const { data, isPending, isError, error, refetch } = useHouseholds();
  const items = data?.items ?? [];
  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
      <OfflineBanner />
      <AppHeader />
      <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4" data-testid="households">
        <header className="flex flex-col gap-1">
          <h1 className="text-xl font-bold">{t("core.household.selectorTitle")}</h1>
          <p className="text-sm text-muted">{t("core.household.selectorIntro")}</p>
        </header>
        {isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {isError ? (
          <>
            <p role="alert" className="text-sm text-danger">
              {failureText(error, t)}
            </p>
            <Button variant="secondary" onClick={() => void refetch()}>
              {t("common.retry")}
            </Button>
          </>
        ) : null}
        <HouseholdList title={t("core.household.activeSection")} items={items.filter((household) => household.status !== "ARCHIVED")} testId="households-active" />
        <HouseholdList title={t("core.household.archivedSection")} items={items.filter((household) => household.status === "ARCHIVED")} testId="households-archived" />
        <PendingRemovals />
        {canCreate ? (
          <Button asChild className="self-start">
            <Link to="/households/new">
              <Icon name="Plus" />
              {t("core.household.create")}
            </Link>
          </Button>
        ) : null}
        <InviteEntry />
      </main>
    </div>
  );
}
