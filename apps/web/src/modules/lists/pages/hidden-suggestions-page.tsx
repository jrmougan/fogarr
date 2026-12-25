import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHiddenSuggestions, useRestoreSuggestion } from "@fogarr/module-lists/client/use-organize";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import type { ListType } from "@fogarr/module-lists/domain/types";
import { failureText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button } from "@/ui";
import { canWriteHousehold } from "../components/read-only";

/** «Artículos que ya no se sugieren» (RF-LIS-20 CA5): deshace «No sugerir más», para todo el hogar. La ruta exige `lists.item.update`. */
export function HiddenSuggestionsPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const hidden = useHiddenSuggestions(household.id);
  const restore = useRestoreSuggestion(household.id);
  const writable = canWriteHousehold(household);
  const items = hidden.data?.items ?? [];
  const error = restore.error ?? hidden.error;

  return (
    <div className="flex flex-col gap-4" data-testid="hidden-suggestions">
      <div className="flex flex-col gap-1">
        <Link to="/h/$householdId/lists" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
          {t("lists.detail.back")}
        </Link>
        <h1 className="text-xl font-bold">{t("lists.hidden.title")}</h1>
        <p className="text-sm text-muted">{t("lists.hidden.intro")}</p>
      </div>
      {writable ? null : <output className="block rounded-card border border-border bg-surface px-3 py-2 text-sm">{t("lists.detail.readOnlyBanner")}</output>}
      {hidden.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(error, t)}
        </p>
      ) : null}
      {restore.isSuccess ? <output className="block text-sm text-muted">{t("lists.hidden.restored", { name: restore.data.name })}</output> : null}
      {hidden.isSuccess && items.length === 0 ? <p className="text-sm text-muted">{t("lists.hidden.empty")}</p> : null}
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-3 rounded-card border border-border bg-surface px-3 py-2" data-hidden={item.name}>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="break-words">{item.name}</span>
              <span className="text-sm text-muted">{t(`lists.type.${capabilitiesOf(item.type).known ? (item.type as ListType) : "unknown"}`)}</span>
            </span>
            {writable ? (
              <Button variant="secondary" className="shrink-0" disabled={restore.isPending} aria-label={t("lists.hidden.restoreLabel", { name: item.name })} onClick={() => restore.mutate(item)}>
                {t("lists.hidden.restore")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
