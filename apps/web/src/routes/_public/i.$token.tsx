import { createFileRoute } from "@tanstack/react-router";
import { loadSession } from "@/core/auth";
import { InvitePage } from "@/core/components";

// Página pública de una invitación (RF-NUC-47): vale con sesión y sin ella.
export const Route = createFileRoute("/_public/i/$token")({
  beforeLoad: async ({ context }) => ({ signedIn: (await loadSession(context)) !== null }),
  component: InviteRoute,
});

function InviteRoute() {
  const { token } = Route.useParams();
  const { signedIn } = Route.useRouteContext();
  return <InvitePage token={token} signedIn={signedIn} />;
}
