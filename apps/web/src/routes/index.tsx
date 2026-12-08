import { createFileRoute } from "@tanstack/react-router";
import { HomePage } from "@/core/components";

export const Route = createFileRoute("/")({
  component: HomePage,
});
