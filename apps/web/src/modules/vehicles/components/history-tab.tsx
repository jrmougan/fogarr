import { useState } from "react";
import { useTranslations } from "use-intl";
import { useVehicleTimeline } from "@fogarr/module-vehicles/client/use-timeline";
import { TIMELINE_KINDS, type TimelineItem, type TimelineKind, type VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { InternalLink } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { SelectField } from "@/ui";
import { Badge, EmptyState, PagedList, useCurrency, useEnumLabel, useFormat } from "./shared";

function TimelineRow({ householdId, item, currency }: { householdId: string; item: TimelineItem; currency: string }) {
  const label = useEnumLabel();
  const { date, km, money } = useFormat();
  return (
    <li className="flex items-start gap-3 rounded-card border border-border bg-surface p-3" data-testid="timeline-item" data-kind={item.kind}>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <time dateTime={item.date}>{date(item.date)}</time>
          <Badge>{label("timeline.kind", item.kind)}</Badge>
        </p>
        <InternalLink href={`/h/${householdId}${item.path}`} className="inline-flex min-h-11 items-center font-medium break-words hover:underline">
          {item.title}
        </InternalLink>
        {item.subtitle ? <p className="text-sm break-words text-muted">{item.subtitle}</p> : null}
      </div>
      <div className="shrink-0 text-right text-sm tabular-nums">
        {item.amountCents !== null && currency ? <p className="font-medium">{money(item.amountCents, currency)}</p> : null}
        {item.odometerKm === null ? null : <p className="text-muted">{km(item.odometerKm)}</p>}
      </div>
    </li>
  );
}

/** Pestaña «Historial»: todo lo apuntado del vehículo en una sola lista, con filtro por tipo. */
export function HistoryTab({ household, vehicle }: { household: HouseholdView; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const currency = useCurrency(household.id);
  const [kind, setKind] = useState<TimelineKind | undefined>();
  const timeline = useVehicleTimeline(household.id, vehicle.id, kind ? { kind } : {});
  const items = (timeline.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <div className="flex flex-col gap-4" data-testid="history-tab">
      <SelectField
        label={t("vehicles.timeline.filter")}
        value={kind ?? ""}
        options={[{ value: "", label: t("vehicles.timeline.all") }, ...TIMELINE_KINDS.map((value) => ({ value, label: t(`vehicles.timeline.kind.${value}`) }))]}
        onChange={(event) => setKind(TIMELINE_KINDS.find((value) => value === event.target.value))}
      />
      <PagedList query={timeline} isEmpty={items.length === 0} empty={<EmptyState text={t(kind ? "vehicles.timeline.emptyKind" : "vehicles.timeline.empty")} testId="timeline-empty" />}>
        <ul className="flex flex-col gap-2">
          {items.map((item) => (
            <TimelineRow key={`${item.kind}:${item.id}`} householdId={household.id} item={item} currency={currency} />
          ))}
        </ul>
      </PagedList>
    </div>
  );
}
