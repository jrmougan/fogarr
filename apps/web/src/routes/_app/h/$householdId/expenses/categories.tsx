import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { CategoriesPage } from "@/modules/expenses/pages/categories-page";

export const Route = createFileRoute("/_app/h/$householdId/expenses/categories")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.category.read"),
  component: CategoriesPageRoute,
});

function CategoriesPageRoute() {
  const { household } = Route.useRouteContext();
  return <CategoriesPage household={household} />;
}
