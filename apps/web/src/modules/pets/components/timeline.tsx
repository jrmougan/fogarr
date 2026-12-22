import { useState } from "react";
import { useTranslations } from "use-intl";
import { useTimeline } from "@fogarr/module-pets/client/use-timeline";
import { TIMELINE_KINDS, type PetDetail, type TimelineItem, type TimelineKind } from "@fogarr/module-pets/domain/types";
import { InternalLink } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Badge, EmptyState, PagedList, useEnumLabel, useFormat } from "./shared";

/** Las vacunas y las desparasitaciones tienen aquí su pantalla; lo demás, donde diga el servidor. */
const recordPath = (petId: string, item: TimelineItem): string => (item.kind === "VACCINATION" ? `/pets/${petId}/vaccinations/${item.id}` : item.kind === "DEWORMING" ? `/pets/${petId}/dewormings/${item.id}` : item.path);

function Row({ household, petId, item }: { household: HouseholdView; petId: string; item: TimelineItem }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date } = useFormat(household);
  const status = item.status === null || item.status === "COMPLETED" ? null : label(item.kind === "VISIT" ? "visitStatus" : "medicationStatus", item.status);
  return (
    <li className="flex flex-col rounded-card border border-border bg-surface p-3" data-testid="timeline-item" data-kind={item.kind}>
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
        <time dateTime={item.date}>{date(item.date)}</time>
        <Badge>{label("timelineKind", item.kind)}</Badge>
        {status ? <Badge tone="primary">{status}</Badge> : null}
      </p>
      <InternalLink href={`/h/${household.id}${recordPath(petId, item)}`} className="inline-flex min-h-11 items-center self-start font-medium break-words hover:underline">
        {item.title}
      </InternalLink>
      {item.subtitle ? <p className="text-sm break-words text-muted">{item.subtitle}</p> : null}
      {item.attachmentCount > 0 ? <p className="text-sm text-muted">{t("pets.timeline.files", { count: item.attachmentCount })}</p> : null}
    </li>
  );
}

/** Cartilla cronológica con filtro por tipo (RF-MAS-22). */
export function Timeline({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const [chosen, setChosen] = useState<readonly TimelineKind[]>([]);
  const timeline = useTimeline(household.id, pet.id, chosen.length > 0 ? chosen.join(",") : undefined);
  const items = (timeline.data?.pages ?? []).flatMap((page) => page.items);
  const toggle = (kind: TimelineKind) => setChosen((current) => TIMELINE_KINDS.filter((value) => (value === kind ? !current.includes(value) : current.includes(value))));
  return (
    <section className="flex flex-col gap-2" data-testid="timeline">
      <h2 className="text-base font-semibold">{t("pets.timeline.title")}</h2>
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">{t("pets.timeline.filter")}</legend>
        {TIMELINE_KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={chosen.includes(kind)}
            onClick={() => toggle(kind)}
            className="min-h-11 rounded-card border border-border px-3 text-sm text-muted focus-visible:outline-2 focus-visible:outline-primary aria-pressed:border-primary aria-pressed:font-medium aria-pressed:text-primary aria-pressed:underline"
            data-testid={`timeline-filter-${kind}`}
          >
            {t(`pets.timelineKind.${kind}`)}
          </button>
        ))}
      </fieldset>
      <PagedList query={timeline} isEmpty={items.length === 0} empty={<EmptyState text={t(chosen.length > 0 ? "pets.timeline.emptyFilter" : "pets.timeline.empty")} testId="timeline-empty" />}>
        <ul className="flex flex-col gap-2">
          {items.map((item) => (
            <Row key={`${item.kind}:${item.id}`} household={household} petId={pet.id} item={item} />
          ))}
        </ul>
      </PagedList>
    </section>
  );
}
