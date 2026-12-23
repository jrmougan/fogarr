import { createFileRoute, redirect } from "@tanstack/react-router";

// Entrada de los avisos y enlaces del núcleo: la lista, con ese suministro destacado.
export const Route = createFileRoute("/_app/h/$householdId/pets/supplies/$supplyId")({
  beforeLoad: ({ params: { householdId, supplyId } }) => {
    throw redirect({ to: "/h/$householdId/pets/supplies", params: { householdId }, search: { supply: supplyId }, replace: true });
  },
});
