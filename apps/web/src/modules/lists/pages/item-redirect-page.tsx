import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useResolvedEntities } from "@fogarr/core/client";
import type { HouseholdView } from "@/core/household";
import { ListNotFound } from "../components/list-not-found";

/**
 * `/lists/items/{itemId}`: abre la lista del elemento con él resaltado. Uno borrado, o de una lista que
 * esta persona no ve, dice lo mismo que una lista que no existe.
 */
export function ItemRedirectPage({ household, itemId, onFound }: { household: HouseholdView; itemId: string; onFound(path: string): void }) {
  const t = useTranslations();
  const resolved = useResolvedEntities(household.id, [{ moduleId: "lists", entityType: "listItem", entityId: itemId }]);
  const href = resolved.data?.items[0]?.href;
  useEffect(() => {
    if (href) onFound(`${href}?${new URLSearchParams({ item: itemId }).toString()}`);
    // `onFound` navega: solo cuenta que haya llegado la ruta.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [href]);
  if (resolved.isError || (resolved.isSuccess && !href)) return <ListNotFound householdId={household.id} error={resolved.error} />;
  return <p className="text-sm text-muted">{t("common.loading")}</p>;
}
