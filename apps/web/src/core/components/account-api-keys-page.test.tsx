import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ApiKey } from "@fogarr/core/contract";
import { renderWithApp } from "@/testing/render";
import { AccountApiKeysPage } from "./account-api-keys-page";

describe("claves de API de solo lectura", () => {
  it("RF-NUC-141 (web): se elige al crear, se explica con un ejemplo y se distingue en la lista", async () => {
    const items: ApiKey[] = [];
    const sent: Array<Record<string, unknown>> = [];
    await renderWithApp(<AccountApiKeysPage />, {
      fetch: async (request) => {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/households")) return Response.json({ items: [], nextCursor: null });
        if (request.method === "GET") return Response.json({ items, nextCursor: null });
        const input = (await request.json()) as { name: string; readOnly: boolean };
        sent.push(input);
        const key: ApiKey = { id: input.name, name: input.name, prefix: "fgr_abcd", household: null, createdAt: "2026-12-23T00:00:00.000Z", lastUsedAt: null, expiresAt: "2027-03-23T00:00:00.000Z", expired: false, readOnly: input.readOnly };
        items.push(key);
        return Response.json({ ...key, key: "fgr_secreta" }, { status: 201 });
      },
    });
    expect((screen.getByLabelText("Qué puede hacer") as HTMLSelectElement).value).toBe("write");
    expect(screen.getByText(/también apuntar uno nuevo/)).toBeDefined();
    await userEvent.type(screen.getByLabelText("Nombre"), "Cuadro");
    await userEvent.selectOptions(screen.getByLabelText("Qué puede hacer"), "read");
    expect(screen.getByText(/pero no apuntar uno/)).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Crear clave" }));
    expect((await screen.findByTestId("api-key-created")).textContent).toContain("pero no cambiar nada");
    expect(sent).toMatchObject([{ name: "Cuadro", readOnly: true }]);
    await waitFor(() => expect(screen.getByTestId("api-keys-list").textContent).toContain("Solo lectura"));
  });
});
