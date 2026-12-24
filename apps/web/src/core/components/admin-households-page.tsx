import { useState, type FormEvent } from "react";
import { useFormatter, useLocale, useTranslations } from "use-intl";
import { useAdminHouseholds, useAdminSettings, useUpdateAdminHousehold } from "@fogarr/core/client";
import { isKnownValue, type AdminHousehold } from "@fogarr/core/contract";
import { HOUSEHOLD_STATUSES, HOUSEHOLD_TYPES } from "@fogarr/core/kernel";
import { Button, TextField } from "@/ui";
import { ErrorNote, LoadMore, parseQuotaMb, QueryNote, QuotaInvalid } from "./admin-parts";
import { formatBytes, formatMegabytes } from "./format-bytes";

function QuotaForm({ household, onSaved, onCancel }: { household: AdminHousehold; onSaved(): void; onCancel(): void }) {
  const t = useTranslations();
  const update = useUpdateAdminHousehold();
  const [text, setText] = useState(household.attachmentQuotaMb === null ? "" : String(household.attachmentQuotaMb));
  const [invalid, setInvalid] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (update.isPending) return;
    const quota = parseQuotaMb(text);
    setInvalid(quota === undefined);
    if (quota === undefined) return;
    update.mutate({ targetHouseholdId: household.id, attachmentQuotaMb: quota }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} data-testid="admin-quota-form">
      <TextField
        label={t("core.admin.quota.label")}
        hint={t("core.admin.households.quotaHint")}
        inputMode="numeric"
        autoComplete="off"
        value={text}
        aria-invalid={invalid}
        onChange={(event) => setText(event.target.value)}
      />
      {invalid ? <QuotaInvalid /> : null}
      {update.isError ? <ErrorNote error={update.error} /> : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={update.isPending}>
          {t("common.save")}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={update.isPending}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}

function HouseholdItem({ household, defaultQuotaMb }: { household: AdminHousehold; defaultQuotaMb: number | null | undefined }) {
  const t = useTranslations();
  const format = useFormatter();
  const locale = useLocale();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const name = household.personalOf ? t("core.admin.households.personalOf", { name: household.personalOf.name }) : household.name;
  const type = isKnownValue(HOUSEHOLD_TYPES, household.type) ? t(`core.household.type.${household.type}`) : t("core.admin.households.typeUnknown");
  const status = isKnownValue(HOUSEHOLD_STATUSES, household.status) ? household.status : "unknown";
  const quota =
    household.attachmentQuotaMb !== null
      ? t("core.admin.households.quotaOwn", { size: formatMegabytes(locale, household.attachmentQuotaMb) })
      : defaultQuotaMb === undefined
        ? t("core.admin.households.quotaInherited")
        : defaultQuotaMb === null
          ? t("core.admin.households.quotaNone")
          : t("core.admin.households.quotaDefault", { size: formatMegabytes(locale, defaultQuotaMb) });
  return (
    <li className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3" data-household={household.id}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
          <h3 className="font-medium wrap-anywhere">{name}</h3>
          <p className="text-sm text-muted">
            {type} · {t(`core.admin.households.statuses.${status}`)} · {t("core.household.memberCount", { count: household.memberCount })}
            {household.removalDueAt ? ` · ${t("core.household.removalDue", { date: format.dateTime(new Date(household.removalDueAt), { dateStyle: "long" }) })}` : ""}
          </p>
          <p className="text-sm text-muted">{t("core.admin.households.created", { date: format.dateTime(new Date(household.createdAt), { dateStyle: "medium" }) })}</p>
          <p className="text-sm">
            {t("core.admin.households.used", { size: formatBytes(locale, household.attachmentBytes) })} · <span data-testid="admin-household-quota">{quota}</span>
          </p>
        </div>
        {editing ? null : (
          <Button
            variant="secondary"
            aria-label={t("core.admin.households.editQuotaOf", { name })}
            onClick={() => {
              setSaved(false);
              setEditing(true);
            }}
          >
            {t("core.admin.households.editQuota")}
          </Button>
        )}
      </div>
      {editing ? (
        <QuotaForm
          household={household}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setSaved(true);
          }}
        />
      ) : null}
      <output className="text-sm text-muted empty:hidden">{saved ? t("core.admin.households.saved") : null}</output>
    </li>
  );
}

/** Hogares de la instancia (RF-NUC-68, `/admin/households`): cuántos hay y cuánto ocupan, nunca su contenido. */
export function AdminHouseholdsPage() {
  const t = useTranslations();
  const query = useAdminHouseholds();
  const settings = useAdminSettings();
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <div className="flex flex-col gap-4" data-testid="admin-households">
      <p className="text-sm text-muted">{t("core.admin.households.privacy")}</p>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-muted">{t("core.admin.households.list")}</h2>
        {query.data && !query.isError ? null : <QueryNote query={query} />}
        {query.data && items.length === 0 ? <p className="text-sm text-muted">{t("core.admin.households.empty")}</p> : null}
        <ul className="flex flex-col gap-2" data-testid="admin-households-list">
          {items.map((household) => (
            <HouseholdItem key={household.id} household={household} defaultQuotaMb={settings.data?.defaultAttachmentQuotaMb} />
          ))}
        </ul>
        <LoadMore query={query} />
      </section>
    </div>
  );
}
