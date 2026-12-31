import { useTranslations } from "use-intl";
import { useResolvedEntities } from "@fogarr/core/client";
import type { ActivityEntry } from "@fogarr/core/contract";
import { entityRefKey, type EntityRef } from "@fogarr/core/kernel";
import { activityRef } from "./activity-view";
import { InternalLink } from "./internal-link";

/** El resumen, enlazado a su entidad SOLO si el servidor la resuelve: existe y el miembro la ve (RF-NUC-164). */
function LinkedSummary({ householdId, summary, target, refs }: { householdId: string; summary: string; target: EntityRef; refs: readonly EntityRef[] }) {
  // Todas las filas de una página piden las mismas referencias: es UNA consulta. Si falla o tarda, sin enlace.
  const resolved = useResolvedEntities(householdId, refs);
  const key = entityRefKey(target);
  const href = resolved.data?.items.find((item) => entityRefKey(item.ref as EntityRef) === key)?.href;
  if (!href) return summary;
  return (
    <InternalLink href={href} className="-my-3 inline-block py-3 underline-offset-2 hover:underline">
      {summary}
    </InternalLink>
  );
}

/** Quién: la persona, con «mediante API» si fue una clave suya; fogarr si fue el sistema. */
function useActorText(): (entry: ActivityEntry) => string {
  const t = useTranslations();
  return (entry) => {
    if (entry.actorKind === "system") return t("core.activityPage.system");
    const name = entry.actor?.displayName ?? t("core.member.former");
    return entry.actorKind === "api" ? `${name} · ${t("core.activityPage.viaApi")}` : name;
  };
}

/**
 * Una entrada de la actividad: qué, quién y cuándo. La usan el widget, la página y la cronología
 * de una ficha. Con `refs` (las de su página) el resumen enlaza a su entidad; con `showChanges`
 * se detallan los cambios (RF-NUC-112).
 */
export function ActivityEntryRow({
  householdId,
  entry,
  when,
  refs,
  showChanges = false,
}: {
  householdId: string;
  entry: ActivityEntry;
  /** Fecha u hora ya con formato. */
  when: string;
  refs?: readonly EntityRef[];
  showChanges?: boolean;
}) {
  const t = useTranslations();
  const actorText = useActorText();
  const target = refs ? activityRef(entry) : null;
  const details = showChanges ? (entry.details ?? []) : [];
  return (
    <li className="flex flex-col gap-0.5" data-testid="activity-entry" data-event={entry.event}>
      <p className="text-sm break-words">{refs && target ? <LinkedSummary householdId={householdId} summary={entry.summary} target={target} refs={refs} /> : entry.summary}</p>
      {details.length > 0 ? (
        <ul className="flex flex-col text-sm text-muted" data-testid="activity-changes">
          {details.map(({ field, label, from, to }) => (
            <li key={field} className="break-words">
              {from === null && to === null
                ? t("core.activityPage.timeline.changed", { label })
                : t("core.activityPage.timeline.change", { label, from: from ?? t("core.activityPage.timeline.noValue"), to: to ?? t("core.activityPage.timeline.noValue") })}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-xs text-muted">
        <span data-testid="activity-actor">{actorText(entry)}</span> · <time dateTime={entry.createdAt}>{when}</time>
      </p>
    </li>
  );
}
