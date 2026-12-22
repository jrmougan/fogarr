import { createFileRoute, redirect } from "@tanstack/react-router";

// Ruta de entrada de los avisos y los enlaces a una póliza: la abre en la pantalla de seguros.
export const Route = createFileRoute("/_app/h/$householdId/pets/insurance/$policyId")({
  beforeLoad: ({ params: { householdId, policyId } }) => {
    throw redirect({ to: "/h/$householdId/pets/insurance", params: { householdId }, search: { policy: policyId }, replace: true });
  },
});
