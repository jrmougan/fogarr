import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { InstanceStatus } from "@fogarr/core/contract";
import messages from "@fogarr/core/i18n/messages/es.json";
import { STATUS_CHECK_IDS, STATUS_LEVELS, STATUS_REASON_LEVELS, STATUS_REASONS } from "@fogarr/core/kernel";
import { renderWithApp } from "@/testing/render";
import { AdminStatusPage } from "./admin-status-page";

const status = messages.core.admin.status;
const storage: InstanceStatus["storage"] = { freeBytes: 5 * 1024 ** 3, totalBytes: 20 * 1024 ** 3, attachmentBytes: 1536 * 1024, backupBytes: null, databaseBytes: 900 };
const show = async (checks: InstanceStatus["checks"]) => {
  let requests = 0;
  await renderWithApp(<AdminStatusPage />, {
    fetch: () => {
      requests += 1;
      return Response.json({ checkedAt: "2026-12-22T10:00:00.000Z", checks, storage } satisfies InstanceStatus);
    },
  });
  await screen.findByTestId("admin-status");
  return () => requests;
};
const item = (id: string) => within(document.querySelector<HTMLElement>(`[data-check="${id}"]`) as HTMLElement);

describe("RF-NUC-05 (textos): cada resultado del estado se explica", () => {
  it("toda comprobación, nivel y motivo tiene su texto en es; si no es `ok`, también qué hacer", () => {
    for (const id of STATUS_CHECK_IDS) expect(status.checks[id], id).toBeTruthy();
    for (const level of STATUS_LEVELS) expect(status.levels[level], level).toBeTruthy();
    for (const reason of STATUS_REASONS) {
      const text = status.reasons[reason] as { title: string; body: string; action?: string };
      expect(text?.title, reason).toBeTruthy();
      expect(text?.body, reason).toBeTruthy();
      expect(Boolean(text?.action), reason).toBe(STATUS_REASON_LEVELS[reason] !== "ok");
    }
    // Y ningún texto se queda para un motivo que ya no existe.
    expect(Object.keys(status.reasons).toSorted()).toEqual([...STATUS_REASONS, "unknown"].toSorted());
  });

  it("todos se pintan sin parámetros: ninguna clave cruda ni etiqueta a la vista", async () => {
    await show(STATUS_REASONS.map((reason) => ({ id: reason, level: STATUS_REASON_LEVELS[reason], reason, params: {} })));
    const text = screen.getByTestId("admin-status").textContent ?? "";
    expect(text).not.toMatch(/core\.admin|<\/?code>|[{}]/);
  });
});

describe("RF-NUC-05 (pantalla de estado)", () => {
  it("lo que hay que revisar va primero, con cuántas cosas son y qué hacer", async () => {
    await show([
      { id: "https", level: "ok", reason: "httpsOk", params: {} },
      { id: "backup", level: "warning", reason: "backupStale", params: { lastBackupAt: "2026-12-01T03:00:00.000Z" } },
      { id: "ocr", level: "info", reason: "ocrOff", params: {} },
      { id: "worker", level: "error", reason: "workerDown", params: {} },
    ]);
    expect(screen.getByTestId("admin-status-summary").textContent).toBe("2 cosas que revisar");
    expect([...document.querySelectorAll("[data-check]")].map((node) => node.getAttribute("data-check"))).toEqual(["worker", "backup", "https", "ocr"]);
    expect(item("worker").getByText("No funciona")).toBeDefined();
    expect(item("worker").getByText("docker compose restart app")).toBeDefined();
    expect(item("worker").getByText(/Última señal: ninguna todavía/)).toBeDefined();
    expect(item("backup").getByText(/1 dic 2026/)).toBeDefined();
    expect(item("https").queryByText("Qué hacer:")).toBeNull();
  });

  it("sin nada que revisar dice «Todo en orden»; enseña el espacio y vuelve a comprobar a mano", async () => {
    const requests = await show([{ id: "disk", level: "ok", reason: "diskOk", params: { freeBytes: 5 * 1024 ** 3, totalBytes: 20 * 1024 ** 3 } }]);
    expect(screen.getByTestId("admin-status-summary").textContent).toBe("Todo en orden");
    expect(item("disk").getByText(/Quedan 5\sGB de 20\sGB/)).toBeDefined();
    const text = screen.getByTestId("admin-storage").textContent;
    expect(text).toMatch(/1,5\sMB/);
    expect(text).toContain("No se ha podido medir");
    await userEvent.click(screen.getByRole("button", { name: "Volver a comprobar" }));
    await waitFor(() => expect(requests()).toBe(2));
  });

  it("el correo que falla dice cuándo y por qué, también con un código que esta web no conoce", async () => {
    await show([
      { id: "mail", level: "warning", reason: "mailFailing", params: { failedAt: "2026-12-20T10:00:00.000Z", code: "AUTH" } },
      { id: "mail", level: "warning", reason: "mailInsecure", params: {} },
      { id: "otra", level: "warning", reason: "mailFailing", params: { failedAt: "2026-12-20T10:00:00.000Z", code: "QUANTUM" } },
    ]);
    expect(item("mail").getByText(/Falla desde el 20 dic 2026.*: el servidor de correo rechaza el usuario o la contraseña/)).toBeDefined();
    expect(screen.getByText("El correo viaja sin cifrar")).toBeDefined();
    expect(item("otra").getByText(/error inesperado/)).toBeDefined();
  });

  it("un motivo, una comprobación o un nivel de un servidor más nuevo se ven con un texto genérico", async () => {
    await show([{ id: "quantum", level: "purple", reason: "quantumOff", params: { x: 1 } }]);
    expect(item("quantum").getByText("Otra comprobación")).toBeDefined();
    expect(item("quantum").getByText("Sin clasificar")).toBeDefined();
    expect(item("quantum").getByText(/quantumOff/)).toBeDefined();
  });
});

describe("RF-NUC-05 (web): correo de prueba", () => {
  const TO = "ana@fogarr.test";
  const showMail = async (reason: "mailUntested" | "mailUnavailable", answer: () => Response) => {
    const asked = { status: 0 };
    await renderWithApp(<AdminStatusPage />, {
      fetch: (request) => {
        if (request.method === "POST") return answer();
        asked.status += 1;
        return Response.json({ checkedAt: "2026-12-22T10:00:00.000Z", checks: [{ id: "mail", level: "info", reason, params: {} }], storage } satisfies InstanceStatus);
      },
    });
    await screen.findByTestId("admin-status");
    return asked;
  };
  const send = () => userEvent.click(screen.getByRole("button", { name: "Enviar correo de prueba" }));

  it("sin correo en la instancia no se ofrece", async () => {
    await showMail("mailUnavailable", () => new Response(null, { status: 500 }));
    expect(screen.queryByTestId("admin-mail-test")).toBeNull();
  });

  it("dice a qué dirección ha ido y vuelve a pedir el estado", async () => {
    const asked = await showMail("mailUntested", () => Response.json({ sent: true, to: TO, error: null }));
    await send();
    await waitFor(() => expect(screen.getByTestId("admin-mail-test-sent").textContent).toContain(`Enviado a ${TO}`));
    await waitFor(() => expect(asked.status).toBe(2));
  });

  it("si no sale, dice por qué", async () => {
    await showMail("mailUntested", () => Response.json({ sent: false, to: TO, error: "CONNECTION" }));
    await send();
    expect((await screen.findByTestId("admin-mail-test-failed")).textContent).toBe(`No se ha podido enviar a ${TO}: no se puede conectar con el servidor de correo`);
    expect(screen.getByTestId("admin-mail-test-sent").textContent).toBe("");
  });

  it("con demasiadas pruebas seguidas, dice cuánto esperar", async () => {
    await showMail("mailUntested", () => Response.json({ defined: true, code: "RATE_LIMITED", status: 429, message: "Demasiadas", data: { retryAfterSeconds: 200 } }, { status: 429 }));
    await send();
    expect((await screen.findByRole("alert")).textContent).toContain("Vuelve a probar en 4 minutos");
  });
});
