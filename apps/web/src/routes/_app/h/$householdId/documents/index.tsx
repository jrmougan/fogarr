import { createFileRoute, useRouter } from "@tanstack/react-router";
import { isModuleId, type ModuleId } from "@fogarr/core/kernel";
import { DocumentsPage, parseTextSearch } from "@/core/components";
import { requirePermission } from "@/core/household";

// Archivador del hogar (RF-NUC-76). `?open=<id>` abre un documento: es el `href` que da
// `entities.resolve` para `core`/`document`. `?module=<id>` lo abre filtrado por un módulo
// y `?q=`, buscando: es a donde lleva «Ver más» del buscador del hogar.
interface DocumentsSearch {
  open?: string;
  module?: ModuleId;
  q?: string;
}

export const Route = createFileRoute("/_app/h/$householdId/documents/")({
  validateSearch: (search): DocumentsSearch => {
    const q = parseTextSearch(search["q"]);
    return {
      ...(typeof search["open"] === "string" && search["open"] !== "" ? { open: search["open"] } : {}),
      ...(typeof search["module"] === "string" && isModuleId(search["module"]) ? { module: search["module"] } : {}),
      ...(q ? { q } : {}),
    };
  },
  beforeLoad: ({ context }) => requirePermission(context.household, "core.document.read"),
  component: DocumentsRoute,
});

function DocumentsRoute() {
  const { household, registry } = Route.useRouteContext();
  const { open, module, q } = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  return (
    <DocumentsPage
      key={module ?? ""}
      household={household}
      registry={registry}
      openId={open}
      initialModule={module ?? ""}
      query={q}
      onQuery={(next) => {
        // Se escribe un momento después de teclear: si ya se va a otra página, no la cancela.
        if (router.history.location.pathname.endsWith("/documents")) void navigate({ search: ({ q: _old, ...rest }) => ({ ...rest, ...(next ? { q: next } : {}) }), replace: true });
      }}
      onOpen={(documentId) => void navigate({ search: ({ open: _old, ...rest }) => ({ ...rest, ...(documentId ? { open: documentId } : {}) }) })}
    />
  );
}
