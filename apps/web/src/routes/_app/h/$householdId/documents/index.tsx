import { createFileRoute } from "@tanstack/react-router";
import { DocumentsPage } from "@/core/components";
import { requirePermission } from "@/core/household";

// Archivador del hogar (RF-NUC-76). `?open=<id>` abre un documento: es el `href` que da
// `entities.resolve` para `core`/`document`.
export const Route = createFileRoute("/_app/h/$householdId/documents/")({
  validateSearch: (search): { open?: string } => (typeof search["open"] === "string" && search["open"] !== "" ? { open: search["open"] } : {}),
  beforeLoad: ({ context }) => requirePermission(context.household, "core.document.read"),
  component: DocumentsRoute,
});

function DocumentsRoute() {
  const { household, registry } = Route.useRouteContext();
  const { open } = Route.useSearch();
  const navigate = Route.useNavigate();
  return <DocumentsPage household={household} registry={registry} openId={open} onOpen={(documentId) => void navigate({ search: documentId ? { open: documentId } : {} })} />;
}
