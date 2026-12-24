import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { newItemId, useCreateSection, useDeleteSection, useReorderSections, useUpdateSection } from "@fogarr/module-lists/client/use-lists";
import { SECTION_NAME_MAX, type ListSection } from "@fogarr/module-lists/domain/types";
import { failureText } from "@/core/api";
import { Button, ConfirmDialog, Icon, TextField } from "@/ui";

const headingClass = "min-w-0 flex-1 truncate px-1 text-xs font-semibold tracking-wide text-muted uppercase";

/** Cabecera de una sección (RF-LIS-24): su nombre y, con permiso, añadir en ella, renombrar, mover y borrar. */
export function SectionHeader({
  householdId,
  listId,
  section,
  sections,
  itemCount,
  canManage,
  onAddHere,
}: {
  householdId: string;
  listId: string;
  section: ListSection;
  /** Todas, en su orden: para moverla. */
  sections: readonly ListSection[];
  itemCount: number;
  canManage: boolean;
  onAddHere?: (() => void) | undefined;
}) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(section.name);
  const [deleting, setDeleting] = useState(false);
  const update = useUpdateSection(householdId, listId);
  const reorder = useReorderSections(householdId, listId);
  const remove = useDeleteSection(householdId, listId);
  const index = sections.findIndex((entry) => entry.id === section.id);
  const error = update.error ?? reorder.error;

  function move(direction: -1 | 1): void {
    const order = sections.map((entry) => entry.id);
    order.splice(index, 1);
    order.splice(index + direction, 0, section.id);
    reorder.mutate(order);
  }

  function rename(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!name.trim() || update.isPending) return;
    update.mutate({ sectionId: section.id, name: name.trim() }, { onSuccess: () => setOpen(false) });
  }

  return (
    <div className="flex flex-col gap-2 pb-1">
      <div className="flex min-h-11 items-center">
        <h2 className={headingClass}>{section.name}</h2>
        {onAddHere ? (
          <button type="button" onClick={onAddHere} aria-label={t("lists.section.addTo", { name: section.name })} className="flex size-11 shrink-0 items-center justify-center rounded-card text-primary">
            <Icon name="Plus" size={20} />
          </button>
        ) : null}
        {canManage ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => {
              setName(section.name);
              update.reset();
              setOpen((current) => !current);
            }}
            aria-label={t("lists.section.menu", { name: section.name })}
            className="flex size-11 shrink-0 items-center justify-center rounded-card text-muted hover:text-text"
          >
            <Icon name="Ellipsis" size={20} />
          </button>
        ) : null}
      </div>
      {open && canManage ? (
        <form onSubmit={rename} className="flex flex-col gap-3 rounded-card border border-border bg-background p-3" data-testid="section-editor">
          <TextField label={t("lists.section.name")} value={name} maxLength={SECTION_NAME_MAX} required onChange={(event) => setName(event.target.value)} />
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {failureText(error, t)}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={update.isPending || !name.trim()}>
              {t("lists.section.rename")}
            </Button>
            <span className="flex gap-1">
              <Button variant="ghost" disabled={index <= 0 || reorder.isPending} onClick={() => move(-1)} aria-label={t("lists.section.moveUp", { name: section.name })}>
                <Icon name="ArrowUp" size={18} />
              </Button>
              <Button variant="ghost" disabled={index >= sections.length - 1 || reorder.isPending} onClick={() => move(1)} aria-label={t("lists.section.moveDown", { name: section.name })}>
                <Icon name="ArrowDown" size={18} />
              </Button>
            </span>
            <Button
              variant="danger"
              className="ml-auto"
              onClick={() => {
                remove.reset();
                setDeleting(true);
              }}
            >
              <Icon name="Trash2" size={18} />
              {t("lists.section.delete")}
            </Button>
          </div>
        </form>
      ) : null}
      <ConfirmDialog
        open={deleting}
        title={t("lists.section.deleteTitle", { name: section.name })}
        confirmLabel={t("lists.section.delete")}
        cancelLabel={t("lists.section.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => setDeleting(false)}
        onConfirm={() => remove.mutate(section.id, { onSuccess: () => setDeleting(false) })}
      >
        <p>{t("lists.section.deleteBody", { count: itemCount })}</p>
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {failureText(remove.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

/** Botón «Nueva sección», que se convierte en su formulario. */
export function NewSection({ householdId, listId }: { householdId: string; listId: string }) {
  const t = useTranslations();
  // El `id` de la sección que se está creando: repetir el envío tras un fallo no crea otra.
  const [id, setId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const create = useCreateSection(householdId, listId);

  function rename(next: string): void {
    setName(next);
    // Con otro nombre ya no es la misma alta: si la anterior llegó a guardarse, el servidor la rechazaría.
    if (create.isError) {
      create.reset();
      setId(newItemId());
    }
  }

  function close(): void {
    setId(null);
    setName("");
    create.reset();
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (id === null || !name.trim() || create.isPending) return;
    create.mutate({ id, name: name.trim() }, { onSuccess: close });
  }

  if (id === null) {
    return (
      <Button variant="secondary" className="self-start" onClick={() => setId(newItemId())}>
        <Icon name="Plus" size={18} />
        {t("lists.section.new")}
      </Button>
    );
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3" data-testid="new-section">
      {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- se acaba de pulsar «Nueva sección»: el campo es la respuesta */}
      <TextField label={t("lists.section.name")} placeholder={t("lists.section.namePlaceholder")} value={name} maxLength={SECTION_NAME_MAX} required autoFocus onChange={(event) => rename(event.target.value)} />
      {create.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(create.error, t)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={create.isPending || !name.trim()}>
          {t("lists.section.create")}
        </Button>
        <Button variant="secondary" onClick={close} disabled={create.isPending}>
          {t("lists.section.cancel")}
        </Button>
      </div>
    </form>
  );
}
