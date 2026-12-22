import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useCareTask, useCareTasks, useRemoveCareTask, useUpdateCareTask } from "@fogarr/module-pets/client/use-care-tasks";
import { usePets } from "@fogarr/module-pets/client/use-pets";
import type { CareTask } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Card, Icon, SwitchField } from "@/ui";
import { CareTaskForm } from "../components/care-task-form";
import { CareTaskRow } from "../components/care-task-row";
import { CareWeek } from "../components/care-week";
import { RemoveRecord } from "../components/cost";
import { PetsPage, ReadOnlyNote } from "../components/page";
import { backClass, EmptyState, ErrorNote, Loaded, mayDo, PagedList } from "../components/shared";
import type { NewForPetSearch } from "./daily-search";

/** Rutinas del hogar y reparto de la semana (`/pets/care`, RF-MAS-100 y RF-MAS-101). */
export function CarePage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const tasks = useCareTasks(household.id, undefined);
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = tasks;
  useEffect(() => {
    // El reparto de la semana necesita todas las rutinas, no solo la primera página.
    if (hasNextPage && !isFetchingNextPage && !isError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);
  const items = tasks.data?.pages.flatMap((page) => page.items) ?? [];
  const create = mayDo(household, "pets.care.manage");
  return (
    <PetsPage
      household={household}
      title={t("pets.care.pageTitle")}
      back="home"
      testId="care-page"
      action={
        create ? (
          <Button asChild>
            <Link to="/h/$householdId/pets/care/new" params={{ householdId: household.id }} data-testid="care-task-new">
              <Icon name="Plus" />
              {t("pets.care.new")}
            </Link>
          </Button>
        ) : null
      }
    >
      <PagedList query={tasks} isEmpty={items.length === 0} empty={<EmptyState text={t("pets.care.empty")} testId="care-empty" />}>
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">{t("pets.care.routines")}</h2>
          <ul className="flex flex-col gap-2">
            {items.map((task) => (
              <CareTaskRow key={task.id} household={household} task={task} />
            ))}
          </ul>
        </section>
        {/* Con páginas por llegar, el reparto estaría incompleto. */}
        {hasNextPage ? null : <CareWeek household={household} tasks={items} />}
      </PagedList>
    </PetsPage>
  );
}

function BackToCare({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  return (
    <Link to="/h/$householdId/pets/care" params={{ householdId: household.id }} className={backClass}>
      ← {t("pets.care.pageTitle")}
    </Link>
  );
}

/** Alta de una rutina (`/pets/care/new`). */
export function CareTaskNewPage({ household, search, onDone }: { household: HouseholdView; search: NewForPetSearch; onDone(): void }) {
  const t = useTranslations();
  const pets = usePets(household.id);
  return (
    <PetsPage household={household} testId="care-task-new-page">
      <BackToCare household={household} />
      <h1 className="text-xl font-bold">{t("pets.care.new")}</h1>
      {mayDo(household, "pets.care.manage") ? (
        <Loaded query={pets}>{({ items }) => <CareTaskForm household={household} pets={items} petId={search.pet} onSaved={onDone} onCancel={onDone} />}</Loaded>
      ) : (
        <Card>
          <ReadOnlyNote />
        </Card>
      )}
    </PetsPage>
  );
}

function CareTaskEditor({ household, task, onDone }: { household: HouseholdView; task: CareTask; onDone(): void }) {
  const t = useTranslations();
  const pets = usePets(household.id);
  const update = useUpdateCareTask();
  const remove = useRemoveCareTask();
  if (!task.canUpdate || !mayDo(household, "pets.care.manage")) {
    return (
      <>
        <ul>
          <CareTaskRow household={household} task={task} />
        </ul>
        <ReadOnlyNote />
      </>
    );
  }
  return (
    <>
      <Card>
        <SwitchField
          label={t("pets.care.active")}
          description={t("pets.care.activeHint")}
          checked={task.isActive}
          disabled={update.isPending}
          onChange={(event) => update.mutate({ householdId: household.id, careTaskId: task.id, isActive: event.target.checked })}
        />
        <ErrorNote error={update.error} />
      </Card>
      <Loaded query={pets}>{({ items }) => <CareTaskForm household={household} pets={items} task={task} onSaved={onDone} onCancel={onDone} />}</Loaded>
      {task.canDelete ? (
        <RemoveRecord title={t("pets.care.removeTitle", { title: task.title })} description={t("pets.care.removeBody")} pending={remove.isPending} error={remove.error} onRemove={() => remove.mutate({ householdId: household.id, careTaskId: task.id }, { onSuccess: onDone })} />
      ) : null}
    </>
  );
}

/** Una rutina (`/pets/care/{careTaskId}`): editarla, desactivarla o borrarla. */
export function CareTaskPage({ household, careTaskId, onDone }: { household: HouseholdView; careTaskId: string; onDone(): void }) {
  const t = useTranslations();
  const task = useCareTask(household.id, careTaskId);
  return (
    <PetsPage household={household} testId="care-task-page">
      <BackToCare household={household} />
      <h1 className="text-xl font-bold break-words">{task.data?.title ?? t("pets.entity.careTask")}</h1>
      <Loaded query={task} notFound={t("pets.care.missing")}>
        {(data) => <CareTaskEditor household={household} task={data} onDone={onDone} />}
      </Loaded>
    </PetsPage>
  );
}
