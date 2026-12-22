import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { Vehicle } from "@fogarr/module-vehicles/domain/types";
import { AttachmentImage } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { cn, Icon } from "@/ui";
import { DueStatusBadge } from "./due";
import { OpenIssuesBadge } from "./open-issues";
import { backClass, Badge, useEnumLabel, useFormat } from "./shared";
import type { VehicleTab } from "./tabs";

/** A dónde vuelve una pantalla: al garaje o a la ficha de un vehículo (en una de sus pestañas). */
export type VehiclesBack = "garage" | { vehicleId: string; name?: string | undefined; tab?: VehicleTab };

/** Pantalla del módulo: volver, título y acciones. */
export function VehiclesPage({ household, title, back, action, testId, children }: { household: HouseholdView; title?: string; back?: VehiclesBack; action?: ReactNode; testId: string; children: ReactNode }) {
  const t = useTranslations();
  return (
    <div className="flex max-w-3xl flex-col gap-4" data-testid={testId}>
      {back === "garage" ? (
        // `garage`: con un solo vehículo, sin ella volvería a abrir su ficha.
        <Link to="/h/$householdId/vehicles" params={{ householdId: household.id }} search={{ garage: true }} className={backClass}>
          ← {t("vehicles.garage.title")}
        </Link>
      ) : back ? (
        <Link to="/h/$householdId/vehicles/$vehicleId" params={{ householdId: household.id, vehicleId: back.vehicleId }} search={back.tab ? { tab: back.tab } : {}} className={backClass}>
          ← {back.name ?? t("vehicles.entity.vehicle")}
        </Link>
      ) : null}
      {title || action ? (
        <header className="flex flex-wrap items-start justify-between gap-2">
          {title ? <h1 className="text-xl font-bold break-words">{title}</h1> : <span />}
          {action}
        </header>
      ) : null}
      {children}
    </div>
  );
}

const TYPE_ICONS: Record<string, string> = { VAN: "Truck", MOTORHOME: "Caravan", MOTORCYCLE: "Motorbike", MOPED: "Motorbike", BICYCLE: "Bike", EBIKE: "Bike", KICK_SCOOTER: "Zap", TRAILER: "Caravan" };
export const typeIcon = (type: string): string => TYPE_ICONS[type] ?? "Car";

/** Foto del vehículo o, si no tiene (o no carga), el icono de su tipo. Decorativa: el nombre va al lado. */
export function VehiclePhoto({ householdId, vehicle, className }: { householdId: string; vehicle: Pick<Vehicle, "type" | "photoAttachmentId">; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const photo = vehicle.photoAttachmentId;
  if (photo && failed !== photo) return <AttachmentImage householdId={householdId} attachmentId={photo} alt="" className={cn("size-16 shrink-0", className)} onError={() => setFailed(photo)} />;
  return (
    <span className={cn("flex size-16 shrink-0 items-center justify-center rounded-card border border-border bg-background text-muted", className)}>
      <Icon name={typeIcon(vehicle.type)} />
    </span>
  );
}

/** «Seat León · 1234 BCD»: lo que lo identifica además del nombre. */
export const vehicleSubtitle = (vehicle: Pick<Vehicle, "make" | "model" | "plate">): string => [[vehicle.make, vehicle.model].filter(Boolean).join(" "), vehicle.plate].filter(Boolean).join(" · ");

/** Cabecera de la ficha: foto, nombre, matrícula y kilómetros. */
export function VehicleHeader({ household, vehicle, action }: { household: HouseholdView; vehicle: Vehicle; action?: ReactNode }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { km, date } = useFormat();
  return (
    <header className="flex flex-wrap items-start gap-3" data-testid="vehicle-header">
      <VehiclePhoto householdId={household.id} vehicle={vehicle} />
      <div className="min-w-0 flex-1 basis-48">
        <h1 className="text-xl font-bold break-words">{vehicle.name}</h1>
        <p className="text-sm break-words text-muted">{vehicleSubtitle(vehicle) || label("type", vehicle.type)}</p>
        {vehicle.tracksOdometer ? (
          <p className="text-sm tabular-nums" data-testid="vehicle-km">
            {vehicle.currentOdometerKm === null
              ? t("vehicles.odometer.none")
              : vehicle.currentOdometerDate
                ? t("vehicles.odometer.currentOn", { km: km(vehicle.currentOdometerKm), date: date(vehicle.currentOdometerDate) })
                : km(vehicle.currentOdometerKm)}
          </p>
        ) : null}
        <p className="mt-1 flex flex-wrap gap-2">
          {vehicle.archivedAt ? <Badge data-testid="vehicle-archived">{t("vehicles.common.archived")}</Badge> : vehicle.status === "OK" ? null : <DueStatusBadge status={vehicle.status} />}
          <OpenIssuesBadge count={vehicle.openIssueCount} />
        </p>
      </div>
      {action}
    </header>
  );
}

/** Pantalla que no se puede usar: hogar o vehículo archivado, o sin permiso para escribir. */
export function ReadOnlyNote() {
  const t = useTranslations();
  return <p className="text-sm text-muted">{t("vehicles.common.readOnly")}</p>;
}
