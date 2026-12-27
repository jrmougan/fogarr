import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { useNotificationPreferences, useSetNotificationPreferences } from "@fogarr/core/client";
import type { HouseholdNotificationPreferences, NotificationPreferences, NotificationPreferencesSetInput } from "@fogarr/core/contract";
import { failureText } from "@/core/api";
import { Button, Card, Icon, Switch, SwitchField } from "@/ui";
import { QueryNote } from "./admin-parts";

type Channel = "push" | "email" | "chat";
type RowChange = NonNullable<NotificationPreferencesSetInput["rows"]>[number];

/** Un hogar: silenciarlo entero o elegir, por canal, qué avisa. Cada interruptor se guarda al pulsarlo. */
function HouseholdPreferences({ household, channels }: { household: HouseholdNotificationPreferences; channels: readonly Channel[] }) {
  const t = useTranslations();
  const id = useId();
  const set = useSetNotificationPreferences();
  // Aparte de `set.error`, que solo recuerda el último de varios cambios seguidos.
  const [failure, setFailure] = useState<unknown>(null);

  function save(change: Omit<NotificationPreferencesSetInput, "householdId">): void {
    setFailure(null);
    set.mutateAsync({ householdId: household.householdId, ...change }).catch(setFailure);
  }

  return (
    <section className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4" aria-labelledby={id} data-preferences={household.householdId}>
      <h2 id={id} className="flex items-center gap-2 font-semibold wrap-anywhere">
        <span aria-hidden="true">{household.icon ?? <Icon name="House" />}</span>
        {household.name}
      </h2>
      <SwitchField
        label={t("core.notificationPreferences.mute")}
        description={t("core.notificationPreferences.muteHint")}
        aria-label={t("core.notificationPreferences.muteOf", { household: household.name })}
        checked={household.muted}
        onChange={(event) => save({ muted: event.target.checked })}
      />
      <table className="w-full text-sm">
        <caption className="sr-only">{t("core.notificationPreferences.tableOf", { household: household.name })}</caption>
        <thead>
          <tr className="text-xs text-muted">
            <th scope="col" className="text-left font-medium">
              {t("core.notificationPreferences.about")}
            </th>
            {channels.map((channel) => (
              <th key={channel} scope="col" className="w-18 font-medium">
                {t(`core.notificationPreferences.${channel}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {household.rows.map((row) => (
            <tr key={row.scope} className="border-t border-border" data-scope={row.scope}>
              <th scope="row" className="text-left font-medium wrap-anywhere">
                <span className="flex items-center gap-2">
                  <Icon name={row.icon} className="shrink-0" />
                  {row.name}
                </span>
              </th>
              {channels.map((channel) => (
                <td key={channel} className="text-center">
                  <Switch
                    label={t("core.notificationPreferences.cell", { channel: t(`core.notificationPreferences.${channel}`), name: row.name, household: household.name })}
                    checked={row[channel]}
                    disabled={household.muted}
                    onChange={(event) => save({ rows: [{ scope: row.scope as RowChange["scope"], [channel]: event.target.checked }] })}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {channels.includes("email") ? <p className="text-xs text-muted">{t("core.notificationPreferences.emailHint")}</p> : null}
      {failure ? (
        <p role="alert" className="text-sm text-danger">
          {t("core.notificationPreferences.failed", { reason: failureText(failure, t) })}
        </p>
      ) : null}
    </section>
  );
}

function Preferences({ data }: { data: NotificationPreferences }) {
  const t = useTranslations();
  const channels = (["push", "email", "chat"] as const).filter((channel) => data.channels[channel]);
  if (channels.length === 0) {
    return (
      <p className="text-sm" data-testid="preferences-no-channels">
        {t("core.notificationPreferences.noChannels")}
      </p>
    );
  }
  return (
    <>
      {data.channels.push && data.pushDeviceCount === 0 ? (
        <Card>
          <p className="text-sm" data-testid="preferences-no-devices">
            {t("core.notificationPreferences.noDevices")}
          </p>
          <Button asChild variant="secondary" className="self-start">
            <Link to="/account/devices">{t("core.notificationPreferences.toDevices")}</Link>
          </Button>
        </Card>
      ) : null}
      {data.households.length === 0 ? <p className="text-sm text-muted">{t("core.notificationPreferences.noHouseholds")}</p> : null}
      {data.households.map((household) => (
        <HouseholdPreferences key={household.householdId} household={household} channels={channels} />
      ))}
    </>
  );
}

/** Qué avisa y por dónde, hogar a hogar (RF-NUC-94, `/account/notifications`). */
export function AccountNotificationsPage() {
  const t = useTranslations();
  const query = useNotificationPreferences();
  return (
    <div className="flex flex-col gap-4" data-testid="account-notifications">
      <p className="text-sm text-muted">{t("core.notificationPreferences.intro")}</p>
      {query.data ? <Preferences data={query.data} /> : <QueryNote query={query} />}
    </div>
  );
}
