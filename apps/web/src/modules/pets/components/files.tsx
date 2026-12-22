import { useTranslations } from "use-intl";
import { useAttachments, type AttachmentEntityRef } from "@fogarr/core/client";
import type { Attachment } from "@fogarr/core/contract";
import type { AttachmentRole } from "@fogarr/core/lib/attachments";
import { MAX_ATTACHMENTS } from "@fogarr/module-pets/domain/types";
import { AttachmentGallery, AttachmentUploader } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";

/** Ficheros ya subidos de un alta, todavía sin enlazar: se quitan de la lista, no del servidor. */
export function PendingFiles({
  household,
  label,
  accept = "document",
  camera = false,
  files,
  onChange,
}: {
  household: HouseholdView;
  label: string;
  accept?: "image" | "document";
  /** Además, un botón que en el móvil abre la cámara. */
  camera?: boolean;
  files: readonly Attachment[];
  onChange(update: (current: readonly Attachment[]) => Attachment[]): void;
}) {
  const t = useTranslations();
  if (!can(household, "core.attachment.upload")) return null;
  // La subida acaba después de más ediciones: se añade a lo que haya entonces.
  const uploader = { householdId: household.id, accept, disabled: files.length >= MAX_ATTACHMENTS, onUploaded: (file: Attachment) => onChange((current) => [...current, file]) };
  return (
    <div className="flex flex-col gap-2">
      {files.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {files.map((file) => (
            <li key={file.id} className="flex items-center gap-2 text-sm" data-testid="pending-file">
              <span className="min-w-0 flex-1 truncate">{file.originalName}</span>
              <Button
                variant="ghost"
                onClick={() => onChange((current) => current.filter((item) => item.id !== file.id))}
                aria-label={t("pets.files.removeOf", { name: file.originalName })}
                title={t("pets.files.removeOf", { name: file.originalName })}
              >
                <Icon name="X" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {camera ? <AttachmentUploader {...uploader} label={t("pets.files.takePhoto")} capture /> : null}
        <AttachmentUploader {...uploader} label={label} />
      </div>
    </div>
  );
}

/** Los ficheros de un papel ya enlazados a un registro y el botón que añade otro. `onAdd` recibe la lista COMPLETA. */
export function LinkedFiles({
  household,
  entity,
  fileRole,
  label,
  accept = "document",
  writable,
  onAdd,
}: {
  household: HouseholdView;
  entity: AttachmentEntityRef;
  fileRole: AttachmentRole;
  label: string;
  accept?: "image" | "document";
  writable: boolean;
  onAdd(attachmentIds: string[]): Promise<unknown>;
}) {
  const list = useAttachments(household.id, entity, { role: fileRole });
  const ids = list.data?.items.map((item) => item.id) ?? [];
  const canAdd = writable && can(household, "core.attachment.upload") && list.isSuccess;
  return (
    <div className="flex flex-col gap-2">
      <AttachmentGallery household={household} entity={entity} attachmentRole={fileRole} removable={writable} />
      {canAdd ? (
        <AttachmentUploader
          householdId={household.id}
          accept={accept}
          label={label}
          disabled={ids.length >= MAX_ATTACHMENTS}
          onUploaded={async (file) => {
            // Otra persona puede haber añadido uno mientras se subía: se parte de lo que hay AHORA, porque lo que no va se suelta.
            const { data, isError } = await list.refetch();
            if (!data || isError) throw new Error("attachments: no se ha podido releer la lista");
            await onAdd([...data.items.map((item) => item.id), file.id]);
            await list.refetch();
          }}
        />
      ) : null}
    </div>
  );
}
