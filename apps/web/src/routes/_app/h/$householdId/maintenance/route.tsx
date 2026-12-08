import { createFileRoute } from "@tanstack/react-router";
import { requireModule } from "@/core/household";

// Guarda del módulo: si «Mantenimiento» no está activo en el hogar, sus rutas no existen.
export const Route = createFileRoute("/_app/h/$householdId/maintenance")({
  beforeLoad: ({ context }) => requireModule(context.household, "maintenance"),
});
