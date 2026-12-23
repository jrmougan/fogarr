import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useRemoveOtherSessions, useRemoveSession, useSessions } from "@fogarr/core/client";
import type { Session } from "@fogarr/core/contract";
import { Button, Card, ConfirmDialog } from "@/ui";
import { Badge, ErrorNote, QueryNote } from "./admin-parts";

/**
 * Sesiones web abiertas (RF-NUC-14): cerrar una o todas las demás. La de este navegador se cierra con
 * «Cerrar sesión». Los móviles vinculados van aparte, en «Dispositivos».
 */
export function SessionsCard() {
  const t = useTranslations();
  const format = useFormatter();
  const query = useSessions();
  const remove = useRemoveSession();
  const removeOthers = useRemoveOtherSessions();
  const [target, setTarget] = useState<Session | null>(null);
  const [closingOthers, setClosingOthers] = useState(false);
  const [message, setMessage] = useState("");
  const items = query.data?.items ?? [];
  const when = (value: string) => format.dateTime(new Date(value), { dateStyle: "medium", timeStyle: "short" });
  const nameOf = (session: Session | null) =>
    session?.browser && session.os ? t("core.account.sessions.browserOn", { browser: session.browser, os: session.os }) : (session?.browser ?? session?.os ?? t("core.account.sessions.unknown"));

  function closeDialog(): void {
    setTarget(null);
    setClosingOthers(false);
    remove.reset();
    removeOthers.reset();
  }

  return (
    <Card title={t("core.account.sessions.title")}>
      <div className="flex flex-col gap-3" data-testid="sessions">
        <p className="text-sm text-muted">{t("core.account.sessions.intro")}</p>
        {query.data ? null : <QueryNote query={query} />}
        <ul className="flex flex-col gap-2" data-testid="sessions-list">
          {items.map((session) => (
            <li key={session.id} className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-session={session.id} data-current={session.current}>
              <span className="flex min-w-0 flex-1 basis-48 flex-col">
                <span className="flex flex-wrap items-center gap-2 font-medium">
                  {nameOf(session)}
                  {session.current ? <Badge>{t("core.account.sessions.current")}</Badge> : null}
                </span>
                <span className="text-sm text-muted">{t("core.account.sessions.opened", { date: when(session.createdAt) })}</span>
                <span className="text-sm text-muted">{t("core.account.sessions.lastSeen", { date: when(session.lastSeenAt) })}</span>
              </span>
              {session.current ? null : (
                <Button
                  variant="secondary"
                  aria-label={t("core.account.sessions.closeOf", { name: nameOf(session), date: when(session.createdAt) })}
                  onClick={() => {
                    setMessage("");
                    setTarget(session);
                  }}
                >
                  {t("core.account.sessions.close")}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {/* Siempre montado: un lector de pantalla anuncia el cambio. */}
        <output className="text-sm text-muted empty:hidden" data-testid="sessions-message">
          {message}
        </output>
        {items.some((session) => !session.current) ? (
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => {
              setMessage("");
              setClosingOthers(true);
            }}
          >
            {t("core.account.sessions.closeOthers")}
          </Button>
        ) : null}
        <Link to="/account/devices" className="flex min-h-11 items-center self-start text-sm text-primary underline">
          {t("core.account.sessions.goToDevices")}
        </Link>
      </div>
      <ConfirmDialog
        open={target !== null}
        title={t("core.account.sessions.closeTitle", { name: nameOf(target) })}
        confirmLabel={t("core.account.sessions.close")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={closeDialog}
        onConfirm={() => {
          if (!target) return;
          remove.mutate(
            { sessionId: target.id },
            {
              onSuccess: () => {
                closeDialog();
                setMessage(t("core.account.sessions.closed"));
              },
            },
          );
        }}
      >
        <p>{t("core.account.sessions.closeBody")}</p>
        {remove.isError ? <ErrorNote error={remove.error} /> : null}
      </ConfirmDialog>
      <ConfirmDialog
        open={closingOthers}
        title={t("core.account.sessions.closeOthersTitle")}
        confirmLabel={t("core.account.sessions.closeOthers")}
        cancelLabel={t("common.cancel")}
        danger
        pending={removeOthers.isPending}
        onCancel={closeDialog}
        onConfirm={() =>
          removeOthers.mutate(
            {},
            {
              onSuccess: ({ revoked }) => {
                closeDialog();
                setMessage(t("core.account.sessions.closedOthers", { count: revoked }));
              },
            },
          )
        }
      >
        <p>{t("core.account.sessions.closeOthersBody")}</p>
        {removeOthers.isError ? <ErrorNote error={removeOthers.error} /> : null}
      </ConfirmDialog>
    </Card>
  );
}
