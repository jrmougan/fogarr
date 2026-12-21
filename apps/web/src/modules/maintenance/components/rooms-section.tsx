import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateRoom, useRemoveRoom, useReorderRooms, useUpdateRoom } from "@fogarr/module-maintenance/client/use-properties";
import { ROOM_KINDS } from "@fogarr/module-maintenance/domain/catalogs";
import type { Property, Room } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, Icon, SelectField, TextField } from "@/ui";
import { FormActions } from "./form-actions";
import { ErrorNote, mayDo } from "./shared";

function RoomForm({ household, propertyId, room, onDone }: { household: HouseholdView; propertyId: string; room?: Room; onDone(): void }) {
  const t = useTranslations();
  const create = useCreateRoom();
  const update = useUpdateRoom();
  const [name, setName] = useState(room?.name ?? "");
  const [kindKey, setKindKey] = useState(room?.kindKey ?? "");
  const [floor, setFloor] = useState(room?.floor === null || room?.floor === undefined ? "" : String(room.floor));
  const [problem, setProblem] = useState<"name" | "floor" | null>(null);
  const mutation = room ? update : create;
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const floorValid = floor.trim() === "" || (/^-?\d+$/.test(floor.trim()) && Number(floor) >= -20 && Number(floor) <= 200);
    const found = name.trim() === "" ? "name" : floorValid ? null : "floor";
    setProblem(found);
    if (found) return;
    const input = { name: name.trim(), kindKey: kindKey || null, floor: floor.trim() === "" ? null : Number(floor) };
    if (room) update.mutate({ householdId: household.id, roomId: room.id, ...input }, { onSuccess: onDone });
    else create.mutate({ householdId: household.id, propertyId, ...input }, { onSuccess: onDone });
  }
  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="room-form">
      <TextField label={t("maintenance.rooms.name")} value={name} maxLength={60} required onChange={(event) => setName(event.target.value)} />
      <SelectField
        label={t("maintenance.rooms.kind")}
        value={kindKey}
        options={[{ value: "", label: t("maintenance.rooms.noKind") }, ...ROOM_KINDS.map((value) => ({ value, label: t(`maintenance.roomKind.${value}`) }))]}
        onChange={(event) => setKindKey(event.target.value)}
      />
      <TextField label={t("maintenance.rooms.floor")} type="number" inputMode="numeric" min={-20} max={200} value={floor} onChange={(event) => setFloor(event.target.value)} />
      <FormActions problem={problem ? t(`maintenance.rooms.error.${problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onDone} />
    </form>
  );
}

/** Estancias de una vivienda (RF-MAN-03): añadir, editar, reordenar y borrar. */
export function RoomsSection({ household, property }: { household: HouseholdView; property: Property }) {
  const t = useTranslations();
  const reorder = useReorderRooms();
  const remove = useRemoveRoom();
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Room | null>(null);
  const writable = mayDo(household, "maintenance.property.update");
  const { rooms } = property;
  const move = (index: number, step: -1 | 1) => {
    const ids = rooms.map((room) => room.id);
    const [moved] = ids.splice(index, 1);
    if (!moved) return;
    ids.splice(index + step, 0, moved);
    reorder.mutate({ householdId: household.id, propertyId: property.id, roomIds: ids });
  };
  return (
    <section className="flex flex-col gap-2" data-testid="rooms">
      <h2 className="text-base font-semibold">{t("maintenance.rooms.title")}</h2>
      {rooms.length === 0 ? <p className="text-sm text-muted">{t("maintenance.rooms.empty")}</p> : null}
      <ol className="flex flex-col gap-2">
        {rooms.map((room, index) => (
          <li key={room.id} className="rounded-card border border-border bg-surface p-3" data-room={room.name}>
            {editing === room.id ? (
              <RoomForm household={household} propertyId={property.id} room={room} onDone={() => setEditing(null)} />
            ) : (
              <div className="flex flex-wrap items-center gap-1">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="font-medium break-words">{room.name}</p>
                  <p className="text-sm text-muted">{[room.floor === null ? null : t("maintenance.rooms.floorOf", { floor: room.floor }), t("maintenance.rooms.assetCount", { count: room.assetCount })].filter(Boolean).join(" · ")}</p>
                </div>
                {writable ? (
                  <div className="flex">
                    <Button variant="ghost" disabled={index === 0 || reorder.isPending} onClick={() => move(index, -1)} aria-label={t("maintenance.rooms.up", { name: room.name })}>
                      <Icon name="ArrowUp" />
                    </Button>
                    <Button variant="ghost" disabled={index === rooms.length - 1 || reorder.isPending} onClick={() => move(index, 1)} aria-label={t("maintenance.rooms.down", { name: room.name })}>
                      <Icon name="ArrowDown" />
                    </Button>
                    <Button variant="ghost" onClick={() => setEditing(room.id)} aria-label={t("maintenance.common.editOf", { name: room.name })}>
                      <Icon name="Pencil" />
                    </Button>
                    <Button variant="ghost" onClick={() => setRemoving(room)} aria-label={t("maintenance.common.removeOf", { name: room.name })}>
                      <Icon name="Trash2" />
                    </Button>
                  </div>
                ) : null}
              </div>
            )}
          </li>
        ))}
      </ol>
      <ErrorNote error={reorder.error} />
      {editing === "new" ? (
        <Card>
          <RoomForm household={household} propertyId={property.id} onDone={() => setEditing(null)} />
        </Card>
      ) : writable ? (
        <Button variant="secondary" className="self-start" onClick={() => setEditing("new")} data-testid="room-new">
          <Icon name="Plus" />
          {t("maintenance.rooms.add")}
        </Button>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        title={t("maintenance.rooms.removeTitle", { name: removing?.name ?? "" })}
        confirmLabel={t("maintenance.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) remove.mutate({ householdId: household.id, roomId: removing.id }, { onSuccess: () => setRemoving(null) });
        }}
      >
        <p>{t("maintenance.rooms.removeBody", { count: removing?.assetCount ?? 0 })}</p>
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </section>
  );
}
