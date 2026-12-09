import { useRouter } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useActivity, useResolvedEntities } from "@fogarr/core/client";
import { entityRefKey, isModuleId, type EntityRef } from "@fogarr/core/kernel";
import type { WidgetProps } from "@/core/household";
import { Card } from "@/ui";
import { WidgetError, WidgetLoading } from "./widget-frame";

/** Entradas que enseña el widget (RF-NUC-64 a). */
export const ACTIVITY_WIDGET_ENTRIES = 5;

/** La referencia de una entrada, si su propietario es uno que esta web conoce. */
function knownRef(ref: { moduleId: string; entityType: string; entityId: string } | null): EntityRef | null {
  if (!ref || !(ref.moduleId === "core" || isModuleId(ref.moduleId))) return null;
  return { moduleId: ref.moduleId, entityType: ref.entityType, entityId: ref.entityId };
}

/**
 * Widget del núcleo «Actividad reciente» (RF-NUC-64 a): las cinco últimas entradas de la
 * actividad del hogar. El resumen llega ya traducido; cuando la entrada se refiere a una
 * entidad que el miembro puede ver (RF-NUC-164), el resumen enlaza a ella.
 */
export function ActivityWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const format = useFormatter();
  const router = useRouter();
  const activity = useActivity(householdId, { limit: ACTIVITY_WIDGET_ENTRIES });
  const items = activity.data?.items.slice(0, ACTIVITY_WIDGET_ENTRIES) ?? [];
  const refs = new Map<string, EntityRef>();
  for (const item of items) {
    const ref = knownRef(item.ref);
    if (ref) refs.set(entityRefKey(ref), ref);
  }
  // Si la resolución falla o tarda, las entradas se pintan igual, sin enlace.
  const resolved = useResolvedEntities(householdId, [...refs.values()]);
  const hrefs = new Map((resolved.data?.items ?? []).map((item) => [entityRefKey(item.ref as EntityRef), item.href]));

  // El destino es una ruta de la propia web que compone el servidor: se abre sin recargar.
  function open(event: MouseEvent<HTMLAnchorElement>, href: string): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    router.history.push(href);
  }

  if (activity.isPending) return <WidgetLoading title={title} />;
  if (activity.isError) return <WidgetError title={title} onRetry={() => void activity.refetch()} />;

  return (
    <Card title={title}>
      {items.length === 0 ? (
        <p className="text-sm text-muted" data-testid="activity-empty">
          {t("core.dashboard.activityEmpty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="activity-list">
          {items.map((item) => {
            const ref = knownRef(item.ref);
            const href = ref ? hrefs.get(entityRefKey(ref)) : undefined;
            return (
              <li key={item.id} className="flex flex-col gap-0.5" data-event={item.event}>
                <p className="text-sm">
                  {href ? (
                    <a href={href} onClick={(event) => open(event, href)} className="hover:underline">
                      {item.summary}
                    </a>
                  ) : (
                    item.summary
                  )}
                </p>
                <p className="text-xs text-muted">
                  {item.actor ? `${item.actor.displayName} · ` : null}
                  <time dateTime={item.createdAt}>{format.dateTime(new Date(item.createdAt), { dateStyle: "medium", timeStyle: "short" })}</time>
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
