import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { API_REVISION } from "@fogarr/api/revision";
import type { ServerMeta } from "@fogarr/core/contract";
import { renderWithApp } from "@/testing/render";
import { ServerStatusCard } from "./server-status-card";

/** Respuesta de `GET /api/v1/meta` con la forma del contrato. */
const meta: ServerMeta = {
  app: "fogarr",
  instanceName: "Casa de pruebas",
  serverVersion: "1.2.3",
  api: { version: 1, revision: API_REVISION, minClientRevision: 1 },
  features: { push: "expo", ocr: false, ephemeral: false, oidc: false },
};

describe("ServerStatusCard", () => {
  it("muestra los datos de GET /api/v1/meta leídos con el cliente compartido", async () => {
    const requests: string[] = [];
    await renderWithApp(<ServerStatusCard />, {
      fetch: async (request) => {
        requests.push(new URL(request.url).pathname);
        return Response.json(meta);
      },
    });
    expect(await screen.findByTestId("instance-name")).toHaveProperty("textContent", "Casa de pruebas");
    expect(screen.getByText("Versión del servidor")).toBeDefined();
    expect(requests).toEqual(["/api/v1/meta"]);
  });

  it("avisa si no hay servidor y permite reintentar; los textos salen en el idioma pedido", async () => {
    let calls = 0;
    await renderWithApp(<ServerStatusCard />, {
      locale: "en",
      fetch: async () => {
        calls += 1;
        return calls === 1 ? new Response(null, { status: 503 }) : Response.json(meta);
      },
    });
    expect((await screen.findByRole("alert")).textContent).toBe("Could not reach the server");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect((await screen.findByTestId("instance-name")).textContent).toBe("Casa de pruebas");
  });
});
