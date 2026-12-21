import { createFileRoute } from "@tanstack/react-router";
import { isModuleId, type ModuleId } from "@fogarr/core/kernel";
import { DocumentsPage } from "@/core/components";
import { requirePermission } from "@/core/household";

// Archivador del hogar (RF-NUC-76). `?open=<id>` abre un documento: es el `href` que da
// `entities.resolve` para `core`/`document`. `?module=<id>` lo abre filtrado por un módulo.
export const Route = createFileRoute("/_app/h/$householdId/documents/")({
  validateSearch: (search): { open?: string; module?: ModuleId } => ({
    ...(typeof search["open"] === "string" && search["open"] !== "" ? { open: search["open"] } : {}),
    ...(typeof search["module"] === "string" && isModuleId(search["module"]) ? { module: search["module"] } : {}),
  }),
  beforeLoad: ({ context }) => requirePermission(context.household, "core.document.read"),
  component: DocumentsRoute,
});

function DocumentsRoute() {
  const { household, registry } = Route.useRouteContext();
  const { open, module } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <DocumentsPage
      key={module ?? ""}
      household={household}
      registry={registry}
      openId={open}
      initialModule={module ?? ""}
      onOpen={(documentId) => void navigate({ search: { ...(module ? { module } : {}), ...(documentId ? { open: documentId } : {}) } })}
    />
  );
}
