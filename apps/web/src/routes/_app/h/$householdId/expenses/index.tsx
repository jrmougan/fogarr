import { createFileRoute } from "@tanstack/react-router";
import { ExpensesHomePage } from "@/modules/expenses/pages/expenses-home-page";

// Fichero fino: la pantalla vive en `src/modules/expenses/pages`.
export const Route = createFileRoute("/_app/h/$householdId/expenses/")({
  component: ExpensesHomePage,
});
