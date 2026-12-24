import { Link, Navigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { newItemId, useAddItem, useClearChecked, useListSnapshot, useSetItemChecked } from "@fogarr/module-lists/client/use-lists";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { groupItems } from "@fogarr/module-lists/domain/ordering";
import { listProgress } from "@fogarr/module-lists/domain/progress";
import type { List, ListItem } from "@fogarr/module-lists/domain/types";
import { errorStatus, failureText } from "@/core/api";
import { AttachmentImage } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, ConfirmDialog, Icon, ProgressBar } from "@/ui";
import { cn } from "@/ui/cn";
import { useQuantityLabel } from "../components/item-row";
import { QuickAdd, type QuickAddValue } from "../components/quick-add";
import { canShop } from "../components/read-only";
import { useAisleVocabulary } from "../components/use-aisle-vocabulary";
import { useWakeLock } from "../components/use-wake-lock";

/**
 * Modo compra (RF-LIS-19): la lista a pantalla completa, para usarla con una mano en el supermercado.
 * Solo existe para una lista de la compra activa y para quien puede marcar; si no, lleva al detalle.
 */
export function ShopPage({ household, listId }: { household: HouseholdView; listId: string }) {
  const t = useTranslations();
  const snapshot = useListSnapshot(household.id, listId);
  const detail = { to: "/h/$householdId/lists/$listId", params: { householdId: household.id, listId } } as const;

  if (snapshot.isPending) return <p className="p-4 text-sm text-muted">{t("common.loading")}</p>;
  // Sin cobertura por un momento, la lista ya cargada sigue en pantalla.
  if (!snapshot.data || errorStatus(snapshot.error) === 404) {
    return (
      <div className="flex flex-col items-start gap-3 p-4" data-testid="list-not-found">
        <p role="alert" className="text-sm text-danger">
          {errorStatus(snapshot.error) === 404 ? t("lists.errors.LIST_NOT_FOUND") : failureText(snapshot.error, t)}
        </p>
        <Button asChild variant="secondary">
          <Link to="/h/$householdId/lists" params={{ householdId: household.id }}>
            {t("lists.detail.back")}
          </Link>
        </Button>
      </div>
    );
  }
  if (!canShop(household, snapshot.data.list)) return <Navigate {...detail} replace />;
  return <Shop household={household} list={snapshot.data.list} items={snapshot.data.items} stale={snapshot.isError ? failureText(snapshot.error, t) : null} />;
}

function Shop({ household, list, items, stale }: { household: HouseholdView; list: List; items: ListItem[]; stale: string | null }) {
  const t = useTranslations();
  useWakeLock();
  const caps = capabilitiesOf(list.type);
  const aisles = useAisleVocabulary(household.id);
  const setChecked = useSetItemChecked(household.id, list.id, household.member.id);
  const addItem = useAddItem(household.id, list.id, household.member.id);
  const clearChecked = useClearChecked();
  const [failure, setFailure] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const { groups, showHeaders } = groupItems(items, { byAisle: caps.aisles, aisles: aisles.aisles });
  const { itemCount, checkedCount, isComplete } = listProgress(items);
  const canAdd = can(household, "lists.item.create");
  // Solo NAVEGA al alta de Gastos, donde está el ticket: no se le pasa nada de la lista (CA4).
  const canScan = household.modules.includes("expenses") && household.status === "ACTIVE" && can(household, "expenses.expense.create");

  async function toggle(item: ListItem): Promise<void> {
    const failed = (reason: string) => setFailure(t(item.isChecked ? "lists.shop.uncheckFailed" : "lists.shop.checkFailed", { name: item.name, reason }));
    setFailure(null);
    // Sin red, TanStack Query dejaría la marca en espera sin decir nada: se dice ya y no se pinta.
    if (!navigator.onLine) return failed(t("core.server.unreachable"));
    try {
      // `mutateAsync`: con varios toques seguidos, `mutate` solo avisaría del fallo del último.
      await setChecked.mutateAsync({ itemId: item.id, checked: !item.isChecked });
    } catch (error) {
      failed(failureText(error, t));
    }
  }

  /** Como al marcar: sin red no se intenta, porque lo que queda en espera se pierde al cerrar la página. */
  function add(value: QuickAddValue): boolean {
    const online = navigator.onLine;
    setFailure(online ? null : t("core.server.unreachable"));
    if (online) addItem.mutateAsync({ id: newItemId(), ...value }).catch((error: unknown) => setFailure(failureText(error, t)));
    return online;
  }

  function clear(): void {
    if (navigator.onLine) return clearChecked.mutate({ householdId: household.id, listId: list.id }, { onSuccess: () => setConfirming(false) });
    setConfirming(false);
    setFailure(t("core.server.unreachable"));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="shop-mode">
      <header className="flex flex-col gap-1 border-b border-border px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        <div className="flex items-baseline justify-between gap-3">
          <h1 className="min-w-0 truncate text-lg font-bold">{list.name}</h1>
          <p className="shrink-0 text-sm font-medium tabular-nums" data-testid="shop-progress">
            {t("lists.shop.progress", { checked: checkedCount, total: itemCount })}
          </p>
        </div>
        <ProgressBar value={checkedCount} max={Math.max(itemCount, 1)} tone={isComplete ? "success" : "primary"} aria-label={t("lists.shop.progressLabel")} />
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="shop-items">
        {stale ? <p className="px-4 py-2 text-sm text-muted">{t("lists.shop.stale", { reason: stale })}</p> : null}
        {items.length === 0 ? <p className="p-4 text-sm text-muted">{t(canAdd ? "lists.shop.empty" : "lists.shop.emptyReadOnly")}</p> : null}
        {groups.map((group) => (
          <section key={group.aisleKey ?? "none"} aria-label={showHeaders ? aisles.name(group.aisleKey) : undefined}>
            {showHeaders ? (
              <h2 className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-background px-4 py-2 text-sm font-semibold">
                {group.aisleKey ? <span aria-hidden="true">{aisles.emoji(group.aisleKey)}</span> : null}
                <span className="min-w-0 truncate">{aisles.name(group.aisleKey)}</span>
              </h2>
            ) : null}
            <ul>
              {group.items.map((item) => (
                <ShopRow key={item.id} item={item} householdId={household.id} onToggle={() => void toggle(item)} />
              ))}
            </ul>
          </section>
        ))}
      </div>

      {/* Lo que se usa con el pulgar, abajo. */}
      <div className="flex flex-col gap-2 border-t border-border bg-surface px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]" data-testid="shop-actions">
        {failure ? (
          <p role="alert" className="text-sm text-danger">
            {failure}
          </p>
        ) : null}
        {isComplete ? (
          <div className="flex items-center justify-between gap-2" data-testid="shop-complete">
            <output className="flex items-center gap-2 text-sm font-medium text-success">
              <Icon name="CircleCheck" size={20} className="shrink-0" />
              {t("lists.shop.complete")}
            </output>
            {can(household, "lists.item.delete") ? (
              <Button
                variant="secondary"
                onClick={() => {
                  clearChecked.reset();
                  setConfirming(true);
                }}
              >
                {t("lists.shop.clear")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {canAdd ? <QuickAdd householdId={household.id} listId={list.id} caps={caps} items={items} compact onAdd={add} /> : null}
        <div className="flex gap-2">
          {canScan ? (
            <Button asChild variant="secondary" className="flex-1 px-2">
              <Link to="/h/$householdId/expenses/new" params={{ householdId: household.id }}>
                <Icon name="Receipt" size={18} />
                {t("lists.shop.scan")}
              </Link>
            </Button>
          ) : null}
          <Button asChild className="flex-1 px-2">
            <Link to="/h/$householdId/lists/$listId" params={{ householdId: household.id, listId: list.id }}>
              {t("lists.shop.finish")}
            </Link>
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={confirming}
        title={t("lists.shop.clearTitle")}
        confirmLabel={t("lists.shop.clear")}
        cancelLabel={t("lists.form.cancel")}
        danger
        pending={clearChecked.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={clear}
      >
        <p>{t("lists.shop.clearBody", { count: checkedCount })}</p>
        {clearChecked.isError ? (
          <p role="alert" className="text-danger">
            {failureText(clearChecked.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

/** Fila de 56 px o más: toda ella marca o desmarca (RF-LIS-19 CA1). */
function ShopRow({ item, householdId, onToggle }: { item: ListItem; householdId: string; onToggle(): void }) {
  const quantity = useQuantityLabel()(item);
  const [broken, setBroken] = useState<string | null>(null);
  const photoId = item.photoAttachmentId && item.photoAttachmentId !== broken ? item.photoAttachmentId : null;
  return (
    <li className="border-b border-border">
      <label
        data-testid="shop-item"
        data-item={item.name}
        className={cn("relative flex min-h-14 w-full cursor-pointer items-center gap-3 px-4 py-2 select-none has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-primary", item.isChecked && "opacity-60")}
      >
        <input type="checkbox" className="sr-only" checked={item.isChecked} onChange={onToggle} />
        <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full border-2", item.isChecked ? "border-primary bg-primary text-on-primary" : "border-border")}>
          {item.isChecked ? <Icon name="Check" size={18} /> : null}
        </span>
        <span className={cn("flex min-w-0 flex-1 flex-col", item.isChecked && "line-through")}>
          <span className="text-base break-words">{item.name}</span>
          {item.note ? <span className="text-sm break-words text-muted">{item.note}</span> : null}
        </span>
        {quantity ? <span className="shrink-0 text-base font-medium tabular-nums">{quantity}</span> : null}
        {photoId ? <AttachmentImage householdId={householdId} attachmentId={photoId} alt="" className="size-11 shrink-0" onError={() => setBroken(photoId)} /> : null}
      </label>
    </li>
  );
}
