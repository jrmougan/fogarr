import { useDeferredValue, useState } from "react";
import { useTranslations } from "use-intl";
import { useCostTargets } from "@fogarr/core/client";
import { entityRefKey, type EntityRef } from "@fogarr/core/kernel";
import { errorText } from "@/core/api";
import type { WebRegistry } from "@/core/household";
import { Button, TextField } from "@/ui";

/** Los que devuelve el servidor por tipo: con tantos, puede haber más. */
const PAGE = 20;

/** Buscador y lista de lo que admite gastos imputados, agrupada por módulo y tipo. Elegir uno lo envía. */
export function AllocationTargets({ householdId, registry, current, disabled, onChoose }: { householdId: string; registry: WebRegistry; current: EntityRef | null; disabled: boolean; onChoose(subject: EntityRef, title: string): void }) {
  const t = useTranslations();
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim());
  const targets = useCostTargets(householdId, q);
  const items = targets.data?.items ?? [];
  const groups = registry.descriptors.flatMap((descriptor) =>
    descriptor.entities.flatMap(({ type, labelKey }) => {
      const members = items.filter((item) => item.ref.moduleId === descriptor.id && item.ref.entityType === type);
      return members.length > 0 ? [{ key: `${descriptor.id}:${type}`, title: `${t(descriptor.nameKey)} · ${t(labelKey)}`, items: members }] : [];
    }),
  );

  return (
    <div className="flex flex-col gap-3 text-text" data-testid="allocation-targets">
      <TextField label={t("expenses.allocation.search")} type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      {targets.isPending ? <p className="text-muted">{t("common.loading")}</p> : null}
      {targets.isError ? (
        <>
          <p role="alert" className="text-danger">
            {errorText(targets.error) ?? t("core.server.unreachable")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void targets.refetch()}>
            {t("common.retry")}
          </Button>
        </>
      ) : null}
      {targets.isSuccess && items.length === 0 ? <p className="text-muted">{t(q ? "expenses.allocation.noMatches" : "expenses.allocation.empty")}</p> : null}
      {items.length > 0 ? (
        <div className="flex max-h-72 flex-col gap-3 overflow-y-auto">
          {groups.map((group) => (
            <section key={group.key} className="flex flex-col gap-1">
              <h3 className="text-xs font-medium text-muted uppercase">{group.title}</h3>
              <ul className="flex flex-col">
                {group.items.map((item) => {
                  const ref = item.ref as EntityRef;
                  const isCurrent = current !== null && entityRefKey(ref) === entityRefKey(current);
                  const detail = [item.subtitle, isCurrent ? t("expenses.allocation.current") : null].filter(Boolean).join(" · ");
                  return (
                    <li key={entityRefKey(ref)}>
                      <button
                        type="button"
                        className="flex min-h-11 w-full flex-col items-start justify-center rounded-card px-3 py-2 text-left hover:bg-background focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
                        disabled={disabled || isCurrent}
                        onClick={() => onChoose(ref, item.title)}
                        data-testid="allocation-target"
                      >
                        <span className="font-medium break-words">{item.title}</span>
                        {detail ? <span className="text-xs text-muted">{detail}</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
      {groups.some((group) => group.items.length >= PAGE) ? <p className="text-xs text-muted">{t("expenses.allocation.more")}</p> : null}
    </div>
  );
}
