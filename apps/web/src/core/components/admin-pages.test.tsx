import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminBackups, AdminDevice, AdminHousehold, AdminUser, InstanceSettings } from "@fogarr/core/contract";
import { signOut, startSso } from "@/core/auth";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { AdminBackupsPage, dailyTime } from "./admin-backups-page";
import { AdminHouseholdsPage } from "./admin-households-page";
import { parseQuotaMb } from "./admin-parts";
import { AdminSettingsPage } from "./admin-settings-page";
import { AdminUserPage } from "./admin-user-page";
import { AdminUsersPage } from "./admin-users-page";
import { HouseholdCreatePage } from "./household-create-page";
import { HouseholdsPage } from "./households-page";

const router = vi.hoisted(() => ({ navigate: vi.fn(async () => undefined), invalidate: vi.fn(async () => undefined) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useRouter: () => router,
  useNavigate: () => router.navigate,
  useRouteContext: () => false,
}));
vi.mock("@/core/auth", async (original) => ({ ...(await original<typeof import("@/core/auth")>()), startSso: vi.fn(async () => ({ ok: true })), signOut: vi.fn(async () => true) }));
beforeEach(() => vi.clearAllMocks());

const URL_ONCE = "https://casa.test/reset-password#token=secreto-de-un-solo-uso";
const USER: AdminUser = {
  id: "u2",
  name: "Leo",
  email: "leo@fogarr.test",
  createdAt: "2026-12-01T10:00:00.000Z",
  lastSeenAt: null,
  disabledAt: null,
  isInstanceAdmin: false,
  twoFactorEnabled: true,
  pendingPassword: false,
  householdCount: 2,
  soleOwnerCount: 1,
  deviceCount: 1,
  apiKeyCount: 2,
  isSelf: false,
};
const DEVICE: AdminDevice = { id: "d1", name: "Móvil de Leo", platform: "IOS", appVersion: "0.1.0", lastSeenAt: null, createdAt: "2026-12-02T10:00:00.000Z" };
const failure = (status: number, code: string, message: string) => Response.json({ defined: true, code, status, message }, { status });

/** Deja a mano la caché de TanStack Query de los proveedores de la prueba. */
let client: QueryClient;
function Spy() {
  const queryClient = useQueryClient();
  useEffect(() => {
    client = queryClient;
  }, [queryClient]);
  return null;
}
const cached = () => JSON.stringify([client.getQueryCache().getAll().map((query) => query.state), client.getMutationCache().getAll().map((mutation) => mutation.state)]);

type Handler = (request: Request, path: string) => Response | Promise<Response>;
const show = (page: ReactNode, handler: Handler) =>
  renderWithApp(
    <>
      <Spy />
      {page}
    </>,
    { fetch: (request) => handler(request, new URL(request.url).pathname.replace("/api/v1", "")) },
  );

async function showUser(change: Partial<AdminUser> = {}, patch?: (body: object) => Response) {
  let user: AdminUser = { ...USER, ...change };
  const bodies: object[] = [];
  await show(<AdminUserPage userId="u2" />, async (request, path) => {
    if (path.endsWith("/devices")) return Response.json({ items: [DEVICE], nextCursor: null });
    if (path.endsWith("/reset-link")) return Response.json({ url: URL_ONCE, expiresAt: "2026-12-22T11:00:00.000Z" }, { status: 201 });
    if (request.method === "PATCH") {
      const body = (await request.json()) as { disabled?: boolean; isInstanceAdmin?: boolean };
      bodies.push(body);
      const rejected = patch?.(body);
      if (rejected) return rejected;
      if (body.disabled !== undefined) user = { ...user, disabledAt: body.disabled ? "2026-12-22T10:00:00.000Z" : null };
      if (body.isInstanceAdmin !== undefined) user = { ...user, isInstanceAdmin: body.isInstanceAdmin };
      return Response.json({ user, revoked: { sessions: 2, devices: 1, apiKeys: 2 } });
    }
    return Response.json(user);
  });
  await screen.findByRole("heading", { name: user.name });
  return bodies;
}
const dialog = () => within(document.querySelector("dialog[open]") ?? document.body);
const press = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name, hidden: true }));

describe("RF-NUC-18 (web): usuarios", () => {
  it("crear una cuenta enseña el enlace una vez, sin dejarlo en ninguna caché", async () => {
    await show(<AdminUsersPage />, (request) =>
      request.method === "POST"
        ? Response.json({ user: { ...USER, pendingPassword: true }, link: { url: URL_ONCE, expiresAt: "2026-12-23T10:00:00.000Z" } }, { status: 201 })
        : Response.json({ items: [USER], nextCursor: null }),
    );
    await press("Crear cuenta");
    await userEvent.type(screen.getByLabelText("Nombre"), "Leo");
    await userEvent.type(screen.getByLabelText("Correo electrónico"), "leo@fogarr.test");
    await press("Crear cuenta");
    expect(((await screen.findByTestId("admin-password-link-value")) as HTMLInputElement).value).toBe(URL_ONCE);
    expect(screen.getByTestId("admin-password-link").textContent).toContain("fogarr no envía este enlace");
    await waitFor(() => expect(cached()).not.toContain("secreto-de-un-solo-uso"));
    await press("Ya lo he copiado");
    expect(screen.queryByTestId("admin-password-link")).toBeNull();
    expect(document.body.innerHTML).not.toContain("secreto-de-un-solo-uso");
  });

  it("un correo repetido se dice y se puede corregir", async () => {
    await show(<AdminUsersPage />, (request) => (request.method === "POST" ? failure(409, "EMAIL_TAKEN", "Ya hay una cuenta con ese correo") : Response.json({ items: [], nextCursor: null })));
    await press("Crear cuenta");
    await userEvent.type(screen.getByLabelText("Nombre"), "Leo");
    await userEvent.type(screen.getByLabelText("Correo electrónico"), "leo@fogarr.test");
    await press("Crear cuenta");
    expect((await screen.findByTestId("admin-user-form-error")).textContent).toBe("Ya hay una cuenta con ese correo");
  });

  it("busca y pagina con «Ver más»", async () => {
    const asked: string[] = [];
    await show(<AdminUsersPage />, (request) => {
      const query = new URL(request.url).searchParams;
      asked.push(query.toString());
      return Response.json(query.get("cursor") ? { items: [{ ...USER, id: "u3", name: "Mar" }], nextCursor: null } : { items: [USER], nextCursor: "c1" });
    });
    await screen.findByText("Leo");
    await press("Ver más");
    await screen.findByText("Mar");
    expect(screen.queryByRole("button", { name: "Ver más" })).toBeNull();
    await userEvent.type(screen.getByLabelText("Buscar por nombre o correo"), " leo ");
    await press("Buscar");
    await waitFor(() => expect(asked).toEqual(["", "cursor=c1", "q=leo"]));
  });

  it("desactivar dice cuánto se corta y que es la única persona propietaria; reactivar, qué no vuelve", async () => {
    const bodies = await showUser();
    await press("Desactivar la cuenta");
    const text = dialog().getByRole("heading", { name: "¿Desactivar la cuenta de Leo?", hidden: true }).parentElement?.textContent ?? "";
    expect(text).toContain("Se desvinculará 1 dispositivo");
    expect(text).toContain("Se anularán 2 claves de API");
    expect(text).toContain("no se borra nada");
    expect(screen.getByTestId("admin-sole-owner").textContent).toContain("En 1 hogar compartido");
    await press("Desactivar");
    await waitFor(() => expect(screen.getByTestId("admin-user-done").textContent).toBe("Cuenta desactivada. Se han cerrado 2 sesiones · 1 dispositivo desvinculado · 2 claves de API anuladas"));
    // Desactivada: ni enlace ni administración, que el servidor rechazaría.
    expect(screen.queryByRole("button", { name: "Generar enlace de contraseña" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dar administración" })).toBeNull();
    await press("Reactivar la cuenta");
    expect(document.body.textContent).toContain("no se recuperan");
    await press("Reactivar");
    await waitFor(() => expect(screen.getByTestId("admin-user-done").textContent).toBe("Cuenta reactivada"));
    expect(bodies).toEqual([{ disabled: true }, { disabled: false }]);
  });

  it("no ofrece desactivarse; al dejar de administrar sale de /admin", async () => {
    await showUser({ isSelf: true, isInstanceAdmin: true });
    expect(screen.queryByRole("button", { name: "Desactivar la cuenta" })).toBeNull();
    await press("Quitar administración");
    await userEvent.click(screen.getAllByRole("button", { name: "Quitar administración", hidden: true }).at(-1) as HTMLElement);
    await waitFor(() => expect(router.navigate).toHaveBeenCalledWith({ to: "/", replace: true }));
  });

  it("el rechazo del servidor se ve en la confirmación, que sigue abierta", async () => {
    await showUser({ isInstanceAdmin: true }, () => failure(409, "LAST_ADMIN", "Tiene que quedar al menos una persona que administre la instalación"));
    await press("Quitar administración");
    await userEvent.click(screen.getAllByRole("button", { name: "Quitar administración", hidden: true }).at(-1) as HTMLElement);
    expect((await screen.findByTestId("admin-user-error")).textContent).toContain("al menos una persona");
  });

  it("generar un enlace avisa de que la persona recibirá un aviso; el enlace no queda en ninguna caché", async () => {
    await showUser();
    await press("Generar enlace de contraseña");
    expect(document.body.textContent).toContain("Leo recibirá un aviso en fogarr");
    await press("Generar enlace");
    expect(((await screen.findByTestId("admin-password-link-value")) as HTMLInputElement).value).toBe(URL_ONCE);
    await waitFor(() => expect(cached()).not.toContain("secreto-de-un-solo-uso"));
  });

  it("quitar el segundo factor dice qué pasa, manda solo ese cambio y lo confirma", async () => {
    const bodies = await showUser();
    await press("Quitar la verificación en dos pasos");
    expect(dialog().getByText("¿Quitar la verificación en dos pasos de Leo?")).toBeDefined();
    expect(document.body.textContent).toContain("Se cerrará su sesión en todos los navegadores");
    expect(document.body.textContent).toContain("Leo recibirá un aviso en fogarr");
    expect(bodies).toEqual([]);
    await press("Quitar");
    await waitFor(() => expect(bodies).toEqual([{ removeTwoFactor: true }]));
    await waitFor(() => expect(screen.getByTestId("admin-user-done").textContent).not.toBe(""));
  });

  it("RF-NUC-178: el perfil de Telegram se valida, se guarda, se prueba y se quita; sin Hermes no se enseña", async () => {
    await showUser();
    expect(screen.queryByTestId("admin-chat")).toBeNull();
    cleanup();

    let user: AdminUser = { ...USER, chatProfile: null };
    const bodies: object[] = [];
    let answer: object = { sent: false, error: "NOT_FOUND" };
    await show(<AdminUserPage userId="u2" />, async (request, path) => {
      if (path.endsWith("/devices")) return Response.json({ items: [], nextCursor: null });
      if (path.endsWith("/chat-test")) return Response.json(answer);
      if (request.method !== "PATCH") return Response.json(user);
      const body = (await request.json()) as { chatProfile: string | null };
      bodies.push(body);
      user = { ...user, ...body };
      return Response.json({ user, revoked: { sessions: 0, devices: 0, apiKeys: 0 } });
    });
    const field = await screen.findByLabelText("Perfil de Hermes");
    expect(screen.queryByRole("button", { name: "Enviar aviso de prueba" })).toBeNull();
    await userEvent.type(field, "Mi Pareja");
    await userEvent.click(within(screen.getByTestId("admin-chat")).getByRole("button", { name: "Guardar" }));
    expect(screen.getByRole("alert").textContent).toContain("Usa minúsculas");
    expect(bodies).toEqual([]);
    await userEvent.clear(field);
    await userEvent.type(field, " leo ");
    await userEvent.click(within(screen.getByTestId("admin-chat")).getByRole("button", { name: "Guardar" }));
    await userEvent.click(await screen.findByRole("button", { name: "Enviar aviso de prueba" }));
    expect((await screen.findByTestId("admin-chat-failed")).textContent).toContain("Hermes no reconoce el envío");
    answer = { sent: true, error: null };
    await userEvent.click(screen.getByRole("button", { name: "Enviar aviso de prueba" }));
    await waitFor(() => expect(screen.getByTestId("admin-chat-done").textContent).toBe("Hermes ha entregado el aviso"));
    await userEvent.click(screen.getByRole("button", { name: "Dejar de avisar" }));
    await waitFor(() => expect(bodies).toEqual([{ chatProfile: "leo" }, { chatProfile: null }]));
  });

  it("si falta confirmar, pide la contraseña, repite la acción sola y no deja la contraseña en ninguna caché", async () => {
    let confirmed = false;
    const sent: unknown[] = [];
    let created = 0;
    await show(<AdminUsersPage />, async (request, path) => {
      if (path === "/admin/confirmation") {
        const body = (await request.json()) as { password: string };
        sent.push(body);
        if (body.password !== "mi-contraseña-secreta") return failure(403, "PASSWORD_INCORRECT", "La contraseña actual no es correcta");
        confirmed = true;
        return Response.json({ confirmedUntil: "2026-12-23T10:10:00.000Z" });
      }
      if (request.method !== "POST") return Response.json({ items: [USER], nextCursor: null });
      if (!confirmed) return Response.json({ defined: true, code: "CONFIRMATION_REQUIRED", status: 403, message: "Antes hay que confirmar que eres tú", data: { method: "password" } }, { status: 403 });
      created += 1;
      return Response.json({ user: USER, link: { url: URL_ONCE, expiresAt: "2026-12-24T10:00:00.000Z" } }, { status: 201 });
    });
    await press("Crear cuenta");
    await userEvent.type(screen.getByLabelText("Nombre"), "Leo");
    await userEvent.type(screen.getByLabelText("Correo electrónico"), "leo@fogarr.test");
    await press("Crear cuenta");
    // Sin `showModal`, jsdom no da el foco a los campos de un diálogo: se cambia su valor.
    const write = async (value: string) => fireEvent.change(await screen.findByLabelText("Tu contraseña"), { target: { value } });
    expect(screen.queryByTestId("admin-user-form-error")).toBeNull();
    await write("otra");
    await press("Confirmar");
    expect((await screen.findByTestId("admin-confirm-error")).textContent).toContain("no es correcta");
    expect(created).toBe(0);
    await write("mi-contraseña-secreta");
    await press("Confirmar");
    expect(((await screen.findByTestId("admin-password-link-value")) as HTMLInputElement).value).toBe(URL_ONCE);
    expect(created).toBe(1);
    expect(sent).toHaveLength(2);
    await waitFor(() => expect(cached()).not.toContain("mi-contraseña-secreta"));
  });

  it("quien no tiene contraseña confirma volviendo a entrar por SSO, y vuelve a la misma página", async () => {
    await showUser({}, () => Response.json({ defined: true, code: "CONFIRMATION_REQUIRED", status: 403, message: "x", data: { method: "signIn" } }, { status: 403 }));
    await press("Desactivar la cuenta");
    await userEvent.click(screen.getByRole("button", { name: "Desactivar", hidden: true }));
    expect((await screen.findByTestId("admin-confirm-sign-in")).textContent).toContain("tu cuenta no tiene contraseña");
    expect(screen.queryByLabelText("Tu contraseña")).toBeNull();
    vi.mocked(startSso).mockResolvedValueOnce({ ok: false, reason: "ssoUnavailable" });
    await press("Volver a entrar");
    expect(startSso).toHaveBeenCalledWith(window.location.pathname, expect.any(Function));
    // Con el proveedor caído, la sesión no se cierra.
    expect(signOut).not.toHaveBeenCalled();
    expect((await screen.findByRole("alert", { hidden: true })).textContent).toContain("Tu sesión sigue abierta");
  });

  it("enseña los dispositivos y confirma antes de desvincular", async () => {
    await showUser();
    await userEvent.click(await screen.findByRole("button", { name: "Desvincular Móvil de Leo" }));
    expect(screen.getByText("¿Desvincular «Móvil de Leo»?")).toBeDefined();
  });
});

describe("RF-NUC-68 (web): hogares y su cuota", () => {
  const HOME: AdminHousehold = {
    id: "h1",
    name: "Casa",
    type: "HOME",
    status: "ACTIVE",
    memberCount: 3,
    attachmentBytes: 10 * 1024 * 1024,
    attachmentQuotaMb: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    personalOf: null,
  };

  it("los personales dicen de quién son; la cuota se fija, se valida y se quita", async () => {
    let home = HOME;
    const sent: unknown[] = [];
    await show(<AdminHouseholdsPage />, async (request, path) => {
      if (path === "/admin/settings") return Response.json({ householdCreation: "anyUser", defaultAttachmentQuotaMb: 2048, environment: SETTINGS.environment });
      if (request.method === "PATCH") {
        const body = (await request.json()) as { attachmentQuotaMb: number | null };
        sent.push(body);
        home = { ...home, ...body };
        return Response.json(home);
      }
      return Response.json({ items: [home, { ...HOME, id: "h2", name: "Personal", type: "PERSONAL", personalOf: { userId: "u2", name: "Leo" } }], nextCursor: null });
    });
    await screen.findByText("Personal de Leo");
    expect(screen.getByTestId("admin-households").textContent).toContain("No se puede ver lo que hay dentro");
    const quota = () => within(document.querySelector('[data-household="h1"]') as HTMLElement).getByTestId("admin-household-quota").textContent;
    await waitFor(() => expect(quota()).toMatch(/Cuota de la instalación: 2\sGB/));
    await press("Cambiar la cuota de Casa");
    const field = screen.getByLabelText("Cuota de adjuntos, en MB");
    await userEvent.type(field, "1,5");
    await press("Guardar");
    expect(screen.getByRole("alert").textContent).toContain("número entero");
    await userEvent.clear(field);
    await userEvent.type(field, "500");
    await press("Guardar");
    await waitFor(() => expect(quota()).toMatch(/Cuota propia: 500\sMB/));
    await press("Cambiar la cuota de Casa");
    await userEvent.clear(screen.getByLabelText("Cuota de adjuntos, en MB"));
    await press("Guardar");
    await waitFor(() => expect(quota()).toMatch(/Cuota de la instalación/));
    expect(sent).toEqual([{ attachmentQuotaMb: 500 }, { attachmentQuotaMb: null }]);
  });

  it("una cuota mal escrita nunca se confunde con «sin cuota»", () => {
    expect(parseQuotaMb("  ")).toBeNull();
    expect(parseQuotaMb(" 12 ")).toBe(12);
    for (const text of ["0", "-1", "1.5", "abc", "1e3", "99999999999"]) expect(parseQuotaMb(text), text).toBeUndefined();
  });
});

const SETTINGS: InstanceSettings = {
  householdCreation: "anyUser",
  defaultAttachmentQuotaMb: null,
  environment: { instanceName: "Casa", registration: "invite", maxMembers: 20, maxUploadMb: 15, disabledModules: ["pets"] },
};

describe("RF-NUC-22 y RF-NUC-77 (web): ajustes de la instancia", () => {
  it("guarda quién crea hogares y la cuota, y enseña las variables de entorno", async () => {
    let settings = SETTINGS;
    await show(<AdminSettingsPage registry={webRegistry} />, async (request) => {
      if (request.method === "PUT") settings = { ...settings, ...((await request.json()) as Partial<InstanceSettings>) };
      return Response.json(settings);
    });
    await userEvent.selectOptions(await screen.findByLabelText("Quién puede crear hogares"), "adminOnly");
    await userEvent.type(screen.getByLabelText("Cuota de adjuntos por hogar, en MB"), "1000");
    await press("Guardar");
    await waitFor(() => expect(screen.getByTestId("admin-settings-saved").textContent).toBe("Ajustes guardados"));
    expect(settings).toMatchObject({ householdCreation: "adminOnly", defaultAttachmentQuotaMb: 1000 });
    expect(router.invalidate).toHaveBeenCalled();
    const environment = screen.getByTestId("admin-environment").textContent ?? "";
    for (const text of ["FOGARR_REGISTRATION", "Solo con invitación", "FOGARR_DISABLED_MODULES", "Mascotas"]) expect(environment).toContain(text);
  });
});

describe("RF-NUC-133 (web): copias", () => {
  const BACKUPS: AdminBackups = {
    items: [{ file: "fogarr-0.1.0-20261222.sql.gz", kind: "auto", version: "0.1.0", createdAt: "2026-12-22T03:00:00.000Z", sizeBytes: 2 * 1024 * 1024, includesAttachments: false }],
    schedule: "0 3 * * *",
    timezone: "Europe/Madrid",
    keep: 7,
    webKeep: 5,
    last: { ok: true, kind: "auto", at: "2026-12-22T03:00:00.000Z", error: null },
    pending: null,
  };

  it("lista, programación, avisos y cómo restaurar; no ofrece ninguna descarga", async () => {
    await show(<AdminBackupsPage />, () => Response.json(BACKUPS));
    expect((await screen.findByTestId("admin-backup-schedule")).textContent).toBe("Todos los días a las 03:00 (Europe/Madrid)");
    expect(screen.getByTestId("admin-backup-notice").textContent).toContain("no los ficheros adjuntos");
    expect(screen.getByTestId("admin-backup-keep").textContent).toContain("Se guardan las 5 últimas copias que pidas aquí: cuando una nueva termina bien, se borra la más antigua de ellas");
    expect(screen.getByTestId("admin-backup-restore").textContent).toContain("restore /data/backups/fogarr-0.1.0-20261222.sql.gz");
    expect(document.querySelector("a[download]")).toBeNull();
    expect(screen.getByRole("link", { name: /guía de copias/ }).getAttribute("rel")).toBe("noreferrer");
  });

  it("pedir una la sigue hasta que termina, y enseña el error si falla", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let backups = BACKUPS;
      let reads = 0;
      await show(<AdminBackupsPage />, (request) => {
        if (request.method === "POST") {
          backups = { ...backups, pending: { requestedAt: "2026-12-22T10:00:00.000Z" } };
          return Response.json({ requestedAt: "2026-12-22T10:00:00.000Z" }, { status: 202 });
        }
        reads += 1;
        return Response.json(backups);
      });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await screen.findByRole("button", { name: "Hacer una copia ahora" }));
      await waitFor(() => expect(screen.getByTestId("admin-backup-pending").textContent).toContain("Haciendo la copia"));
      expect(screen.queryByRole("button", { name: "Hacer una copia ahora" })).toBeNull();
      backups = { ...backups, pending: null, last: { ok: false, kind: "web", at: "2026-12-22T10:01:00.000Z", error: "sin espacio" } };
      await act(() => vi.advanceTimersByTimeAsync(3_500));
      await waitFor(() => expect(screen.getByTestId("admin-backup-last").getAttribute("data-ok")).toBe("false"));
      expect(screen.getByText("El servidor dice: sin espacio")).toBeDefined();
      const settled = reads;
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(reads).toBe(settled);
    } finally {
      vi.useRealTimers();
    }
  });

  it("si no acaba nunca, deja de preguntar y lo dice", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let reads = 0;
      await show(<AdminBackupsPage />, () => {
        reads += 1;
        return Response.json({ ...BACKUPS, pending: { requestedAt: "2026-12-22T10:00:00.000Z" } });
      });
      await screen.findByText(/Haciendo la copia/);
      await act(() => vi.advanceTimersByTimeAsync(10 * 60_000 + 1_000));
      expect(screen.getByTestId("admin-backup-pending").textContent).toContain("tardando más de lo normal");
      const settled = reads;
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(reads).toBe(settled);
    } finally {
      vi.useRealTimers();
    }
  });

  it("solo traduce a palabras un cron diario", () => {
    expect(dailyTime("5 23 * * *")).toBe("23:05");
    for (const cron of ["0 3 * * 1", "*/5 * * * *", "0 25 * * *"]) expect(dailyTime(cron)).toBeNull();
  });
});

describe("RF-NUC-22 (web): sin permiso para crear hogares", () => {
  it("el selector no ofrece crear y la página lo explica en vez de enseñar el formulario", async () => {
    const empty: Handler = () => Response.json({ items: [], nextCursor: null });
    await show(<HouseholdsPage canCreate={false} />, empty);
    expect(screen.queryByRole("link", { name: "Crear hogar" })).toBeNull();
    cleanup();
    await show(<HouseholdsPage canCreate />, empty);
    expect(screen.getByRole("link", { name: "Crear hogar" })).toBeDefined();
    cleanup();
    await show(<HouseholdCreatePage canCreate={false} />, empty);
    expect(screen.getByTestId("household-create-intro").textContent).toContain("solo quien la administra");
    expect(screen.queryByLabelText("Nombre del hogar")).toBeNull();
  });
});
