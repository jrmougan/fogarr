import { createFileRoute } from "@tanstack/react-router";
import { requirePermission } from "@/core/household";
import { SettlementDetailPage } from "@/modules/expenses/pages/settlement-detail-page";

export const Route = createFileRoute("/_app/h/$householdId/expenses/settlements/$settlementId")({
  beforeLoad: ({ context }) => requirePermission(context.household, "expenses.settlement.read"),
  component: SettlementDetailRoute,
});

function SettlementDetailRoute() {
  const { household } = Route.useRouteContext();
  const { settlementId } = Route.useParams();
  return <SettlementDetailPage household={household} settlementId={settlementId} />;
}
