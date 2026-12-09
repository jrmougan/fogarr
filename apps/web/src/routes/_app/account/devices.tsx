import { createFileRoute } from "@tanstack/react-router";
import { AccountDevicesPage } from "@/core/components";

// Dispositivos emparejados: lista, «Añadir dispositivo» y desvincular (RF-NUC-154 y RF-NUC-156).
export const Route = createFileRoute("/_app/account/devices")({
  component: AccountDevicesPage,
});
