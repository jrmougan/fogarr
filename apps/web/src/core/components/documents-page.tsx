import { useDeferredValue, useState } from "react";
import { useTranslations } from "use-intl";
import { useDocuments, useResolvedEntities } from "@fogarr/core/client";
import type { ArchiveEntry } from "@fogarr/core/contract";
import { CORE_DOCUMENT_KINDS, isModuleId, type EntityRef, type ModuleDescriptor, type ModuleId } from "@fogarr/core/kernel";
import { attachmentUrl } from "@/core/attachments";
import { can, type HouseholdView, type WebRegistry } from "@/core/household";
import { Button, CheckboxField, Icon, SelectField, TextField } from "@/ui";
import { DocumentForm } from "./document-form";
import { ArchivedBadge, DocumentDetail, ExpiryBadge, useDocumentKindLabel } from "./document-parts";
import { archiveEntryKey } from "./document-view";
import { InternalLink } from "./internal-link";
import { GroupedSelectField } from "./textarea-field";
import { useToday } from "./use-today";
import { useUrlText } from "./use-url-text";

/** Entradas por página: con la entidad y el emisor de cada una caben en UNA llamada a `entities.resolve` (100). */
const ARCHIVE_PAGE = 40;

const sameRef = (a: EntityRef, b: { moduleId: string; entityType: string; entityId: string }) =>
  a.moduleId === b.moduleId && a.entityType === b.entityType && a.entityId === b.entityId;

function entryRefs(entries: readonly ArchiveEntry[]): EntityRef[] {
  const refs: EntityRef[] = [];
  const add = (ref: EntityRef) => {
    if (!refs.some((known) => sameRef(known, ref))) refs.push(ref);
  };
  for (const entry of entries) {
    if (entry.type === "attachment") add(entry.ref);
    else {
      if (entry.document.subject) add(entry.document.subject);
      if (entry.document.issuerContactId) add({ moduleId: "core", entityType: "contact", entityId: entry.document.issuerContactId });
    }
  }
  return refs;
}

/** Una página del archivador: resuelve de una vez las entidades y emisores que nombra. */
function ArchivePage({
  household,
  entries,
  descriptors,
  onOpen,
}: {
  household: HouseholdView;
  entries: readonly ArchiveEntry[];
  descriptors: readonly ModuleDescriptor[];
  onOpen(documentId: string): void;
}) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const kindLabel = useDocumentKindLabel(descriptors);
  const resolved = useResolvedEntities(household.id, entryRefs(entries));
  const find = (ref: EntityRef) => resolved.data?.items.find((item) => sameRef(ref, item.ref));
  const entityLink = (ref: EntityRef) => {
    const found = find(ref);
    return found ? (
      <InternalLink href={found.href} className="text-primary underline-offset-2 hover:underline" data-testid="archive-entity">
        {found.title}
      </InternalLink>
    ) : null;
  };

  return (
    <>
      {entries.map((entry) => {
        if (entry.type === "attachment") {
          const name = entry.attachment.title ?? entry.attachment.originalName;
          return (
            <li key={archiveEntryKey(entry)} className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="archive-entry" data-type="attachment">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                <Icon name="FileText" size={16} />
                <a href={attachmentUrl(household.id, entry.attachment.id)} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline-offset-2 hover:underline">
                  {name}
                </a>
              </p>
              <p className="flex flex-wrap gap-x-2 text-sm text-muted">
                <span>{t(entry.role === "invoice" ? "core.documents.role.invoice" : "core.documents.role.document")}</span>
                {entityLink(entry.ref)}
              </p>
            </li>
          );
        }
        const { document } = entry;
        const issuer = document.issuerContactId ? find({ moduleId: "core", entityType: "contact", entityId: document.issuerContactId }) : undefined;
        return (
          <li key={archiveEntryKey(entry)} className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="archive-entry" data-type="document" data-document={document.title}>
            <p className="flex flex-wrap items-center gap-2 font-medium">
              <button type="button" onClick={() => onOpen(document.id)} className="text-left break-words text-primary underline-offset-2 hover:underline" data-testid="archive-open">
                {document.title}
              </button>
              <ExpiryBadge expiresOn={document.expiresOn} today={today} />
              {document.archivedAt ? <ArchivedBadge /> : null}
            </p>
            <p className="flex flex-wrap gap-x-2 text-sm text-muted">
              <span>
                {[kindLabel(document.kind), issuer?.title ?? document.issuerName, document.attachments.length > 0 ? t("core.documents.fileCount", { count: document.attachments.length }) : null]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {document.subject ? entityLink(document.subject) : null}
            </p>
          </li>
        );
      })}
    </>
  );
}

/**
 * Archivador del hogar (RF-NUC-76): los documentos generales y los de las entidades de los
 * módulos, más los ficheros con rol `document` o `invoice` enlazados directamente a una
 * entidad (se editan en su ficha). Filtra por módulo, tipo, texto, «Caduca pronto» y
 * archivados; `openId` (de `?open=`) abre un documento.
 */
export function DocumentsPage({
  household,
  registry,
  openId,
  initialModule = "",
  query: initialQuery = "",
  onQuery,
  onOpen,
}: {
  household: HouseholdView;
  registry: WebRegistry;
  openId?: string | undefined;
  /** Filtro de módulo con el que se abre (`?module=`), p. ej. desde las pestañas de un módulo. */
  initialModule?: "" | "core" | ModuleId;
  /** Texto buscado, de la URL (`?q=`). */
  query?: string | undefined;
  onQuery?: ((query: string) => void) | undefined;
  onOpen(documentId: string | undefined): void;
}) {
  const t = useTranslations();
  const activeDescriptors = registry.descriptors.filter((descriptor) => household.modules.includes(descriptor.id));
  const kindLabel = useDocumentKindLabel(registry.descriptors);
  const [module, setModule] = useState<"" | "core" | ModuleId>(initialModule);
  const [kind, setKind] = useState("");
  const [query, setQuery] = useUrlText(initialQuery, onQuery);
  const [expiringSoon, setExpiringSoon] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const q = useDeferredValue(query.trim());
  const list = useDocuments(household.id, {
    limit: ARCHIVE_PAGE,
    ...(module ? { module } : {}),
    ...(kind ? { kind } : {}),
    ...(q ? { q } : {}),
    ...(expiringSoon ? { expiringSoon: true } : {}),
    ...(includeArchived ? { includeArchived: true } : {}),
  });
  const pages = list.data?.pages ?? [];
  const empty = list.isSuccess && pages.every((page) => page.items.length === 0);
  const writable = household.status !== "ARCHIVED";
  const filtered = module !== "" || kind !== "" || q !== "" || expiringSoon || includeArchived;
  const moduleName = (descriptor: ModuleDescriptor) => t(descriptor.nameKey);

  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="documents">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">{t("core.documents.title")}</h1>
        {writable && can(household, "core.document.create") && !creating ? (
          <Button onClick={() => setCreating(true)} data-testid="document-new">
            <Icon name="Plus" />
            {t("core.documents.new")}
          </Button>
        ) : null}
      </header>
      {creating ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">{t("core.documents.form.newTitle")}</h2>
          <DocumentForm
            household={household}
            descriptors={registry.descriptors}
            onSaved={(document) => {
              setCreating(false);
              onOpen(document.id);
            }}
            onCancel={() => setCreating(false)}
          />
        </section>
      ) : null}
      {openId && !creating ? <DocumentDetail key={openId} household={household} documentId={openId} descriptors={registry.descriptors} onClose={() => onOpen(undefined)} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t("core.documents.filter.search")} type="search" value={query} onChange={(event) => setQuery(event.target.value)} data-testid="documents-search" />
        <SelectField
          label={t("core.documents.filter.module")}
          value={module}
          options={[
            { value: "", label: t("core.documents.filter.allModules") },
            { value: "core", label: t("core.documents.filter.general") },
            ...activeDescriptors.map((descriptor) => ({ value: descriptor.id, label: moduleName(descriptor) })),
          ]}
          onChange={(event) => {
            const value = event.target.value;
            setModule(value === "core" ? "core" : isModuleId(value) ? value : "");
          }}
        />
        <GroupedSelectField
          label={t("core.documents.filter.kind")}
          value={kind}
          onChange={setKind}
          emptyLabel={t("core.documents.filter.allKinds")}
          groups={[
            { label: t("core.documents.filter.general"), options: CORE_DOCUMENT_KINDS.map((value) => ({ value, label: kindLabel(value) })) },
            ...activeDescriptors
              .filter((descriptor) => (descriptor.documentKinds ?? []).length > 0)
              .map((descriptor) => ({ label: moduleName(descriptor), options: (descriptor.documentKinds ?? []).map((def) => ({ value: def.key, label: t(def.labelKey) })) })),
          ]}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <CheckboxField label={t("core.documents.filter.expiringSoon")} checked={expiringSoon} onChange={(event) => setExpiringSoon(event.target.checked)} />
        <CheckboxField label={t("core.documents.filter.archived")} checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} />
      </div>
      {list.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {list.isError ? (
        <>
          <p role="alert" className="text-sm text-danger">
            {t("core.documents.loadError")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void list.refetch()}>
            {t("common.retry")}
          </Button>
        </>
      ) : null}
      {empty ? (
        <p className="rounded-card border border-border bg-surface p-4 text-sm" data-testid="documents-empty">
          {t(filtered ? "core.documents.empty.filtered" : "core.documents.empty.none")}
        </p>
      ) : null}
      {!empty && pages.length > 0 ? (
        <ul className="flex flex-col gap-2" data-testid="documents-list">
          {pages.map((page, index) => (
            <ArchivePage key={index} household={household} entries={page.items} descriptors={registry.descriptors} onOpen={onOpen} />
          ))}
        </ul>
      ) : null}
      {list.hasNextPage ? (
        <Button variant="secondary" className="self-center" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage} data-testid="documents-load-more">
          {t("core.documents.loadMore")}
        </Button>
      ) : null}
    </div>
  );
}
