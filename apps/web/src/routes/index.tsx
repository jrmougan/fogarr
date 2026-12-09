import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { defaultHouseholdId, loadSession } from "@/core/auth";

// `/` no tiene página: lleva al hogar del usuario o, sin sesión, a `/login`.
export const Route = createFileRoute("/")({
  beforeLoad: async ({ context }) => {
    const session = await loadSession(context);
    if (!session) throw redirect({ to: "/login", replace: true });
    const householdId = defaultHouseholdId(session);
    if (!householdId) throw notFound();
    throw redirect({ to: "/h/$householdId", params: { householdId }, replace: true });
  },
});
