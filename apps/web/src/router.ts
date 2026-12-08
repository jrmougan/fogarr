import { createRouter } from "@tanstack/react-router";
import { api, queryClient } from "@/core/api";
import type { RouterContext } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { routeTree } from "./routeTree.gen";

const context: RouterContext = { queryClient, api, registry: webRegistry };

export const router = createRouter({
  routeTree,
  context,
  defaultPreload: "intent",
  scrollRestoration: true,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
