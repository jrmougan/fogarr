import { Link, useRouter } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useAdminDevices, useAdminUser, useCreateAdminResetLink, useRevokeAdminDevice, useUpdateAdminUser } from "@fogarr/core/client";
import type { AdminDevice, AdminPasswordLink, AdminUser, AdminUserUpdateInput } from "@fogarr/core/contract";
import { isDevicePlatform } from "@fogarr/core/kernel";
import { Button, Card, ConfirmDialog, Icon } from "@/ui";
import { AdminChatCard } from "./admin-chat-card";
import { AdminConfirmDialog, needsConfirmation } from "./admin-confirm-dialog";
import { ErrorNote, Fact, QueryNote } from "./admin-parts";
import { AdminPasswordLinkCard } from "./admin-password-link-card";
import { AdminUserBadges } from "./admin-users-page";

type Action = "disable" | "enable" | "grant" | "revoke" | "removeTwoFactor" | "link";

const CHANGES: Record<Exclude<Action, "link">, AdminUserUpdateInput> = {
  disable: { disabled: true },
  enable: { disabled: false },
  grant: { isInstanceAdmin: true },
  revoke: { isInstanceAdmin: false },
  removeTwoFactor: { removeTwoFactor: true },
};

/** Una acción con su explicación al lado. */
function ActionRow({ hint, children }: { hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-2 last:border-b-0">
      <p className="min-w-0 flex-1 basis-56 text-sm text-muted">{hint}</p>
      {children}
    </div>
  );
}

/** Título, consecuencias y botón de cada confirmación. */
function useConfirmation(user: AdminUser, action: Action | null): { title: string; confirm: string; danger: boolean; body: ReactNode } {
  const t = useTranslations();
  const name = user.name;
  // El servidor no avisa a quien actúa sobre su propia cuenta.
  const notify = user.isSelf ? null : <p>{t("core.admin.users.willNotify", { name })}</p>;
  switch (action) {
    case "disable":
      return {
        title: t("core.admin.users.disableTitle", { name }),
        confirm: t("core.admin.users.disableConfirm"),
        danger: true,
        body: (
          <>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              <li>{t("core.admin.users.disableSessions")}</li>
              <li>{t("core.admin.users.disableDevices", { count: user.deviceCount })}</li>
              <li>{t("core.admin.users.disableKeys", { count: user.apiKeyCount })}</li>
              <li>{t("core.admin.users.disableKeeps")}</li>
            </ul>
            {user.soleOwnerCount > 0 ? (
              <p className="rounded-card border border-danger p-3 text-text" data-testid="admin-sole-owner">
                {t("core.admin.users.disableSoleOwner", { count: user.soleOwnerCount })}
              </p>
            ) : null}
          </>
        ),
      };
    case "enable":
      return {
        title: t("core.admin.users.enableTitle", { name }),
        confirm: t("core.admin.users.enableConfirm"),
        danger: false,
        body: (
          <>
            <p>{t(user.pendingPassword ? "core.admin.users.enableBodyPending" : "core.admin.users.enableBody")}</p>
            {notify}
          </>
        ),
      };
    case "grant":
      return { title: t("core.admin.users.grantTitle", { name }), confirm: t("core.admin.users.grant"), danger: false, body: <p>{t("core.admin.users.grantBody")}</p> };
    case "revoke":
      return {
        title: user.isSelf ? t("core.admin.users.revokeSelfTitle") : t("core.admin.users.revokeTitle", { name }),
        confirm: t("core.admin.users.revoke"),
        danger: true,
        body: <p>{t(user.isSelf ? "core.admin.users.revokeSelfBody" : "core.admin.users.revokeBody")}</p>,
      };
    case "removeTwoFactor":
      return {
        title: t("core.admin.users.remove2faTitle", { name }),
        confirm: t("core.admin.users.remove2faConfirm"),
        danger: true,
        body: (
          <>
            <p>{t("core.admin.users.remove2faBody")}</p>
            <p>{t("core.admin.users.remove2faSessions")}</p>
            {notify}
          </>
        ),
      };
    default:
      return {
        title: t("core.admin.users.linkConfirmTitle", { name }),
        confirm: t("core.admin.users.linkConfirm"),
        danger: false,
        body: (
          <>
            <p>{t("core.admin.users.linkConfirmBody")}</p>
            {notify}
          </>
        ),
      };
  }
}

function DevicesCard({ user }: { user: AdminUser }) {
  const t = useTranslations();
  const format = useFormatter();
  const query = useAdminDevices(user.id);
  const revoke = useRevokeAdminDevice();
  const [target, setTarget] = useState<AdminDevice | null>(null);
  const close = () => {
    setTarget(null);
    revoke.reset();
  };
  const remove = () => {
    if (target) revoke.mutate({ userId: user.id, deviceId: target.id }, { onSuccess: close });
  };
  return (
    <Card title={t("core.admin.users.devicesTitle")}>
      {query.data && !query.isError ? null : <QueryNote query={query} />}
      {query.data?.items.length === 0 ? <p className="text-sm text-muted">{t("core.admin.users.devicesEmpty")}</p> : null}
      <ul className="flex flex-col gap-2" data-testid="admin-user-devices">
        {query.data?.items.map((device) => (
          <li key={device.id} className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-device={device.id}>
            <span className="flex min-w-0 flex-1 basis-48 flex-col">
              <span className="font-medium wrap-anywhere">{device.name}</span>
              <span className="text-sm text-muted">
                {t("core.devices.summary", { platform: isDevicePlatform(device.platform) ? t(`core.devices.platforms.${device.platform}`) : t("core.devices.platformUnknown"), version: device.appVersion })}
              </span>
              <span className="text-sm text-muted">
                {device.lastSeenAt ? t("core.devices.lastSeen", { date: format.dateTime(new Date(device.lastSeenAt), { dateStyle: "medium", timeStyle: "short" }) }) : t("core.devices.neverSeen")}
              </span>
            </span>
            <Button variant="secondary" onClick={() => setTarget(device)} aria-label={t("core.devices.revokeOf", { name: device.name })}>
              {t("core.devices.revoke")}
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={target !== null && !needsConfirmation(revoke.error)}
        title={t("core.devices.revokeTitle", { name: target?.name ?? "" })}
        confirmLabel={t("core.devices.revoke")}
        cancelLabel={t("common.cancel")}
        danger
        pending={revoke.isPending}
        onCancel={close}
        onConfirm={remove}
      >
        <p>{t("core.admin.users.deviceRevokeBody")}</p>
        {user.isSelf ? null : <p>{t("core.admin.users.willNotify", { name: user.name })}</p>}
        {revoke.isError ? <ErrorNote error={revoke.error} /> : null}
      </ConfirmDialog>
      <AdminConfirmDialog error={revoke.error} onConfirmed={remove} onCancel={close} />
    </Card>
  );
}

function UserDetail({ user }: { user: AdminUser }) {
  const t = useTranslations();
  const format = useFormatter();
  const router = useRouter();
  const update = useUpdateAdminUser();
  const createLink = useCreateAdminResetLink();
  const [action, setAction] = useState<Action | null>(null);
  const [link, setLink] = useState<AdminPasswordLink | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const confirmation = useConfirmation(user, action);
  const disabled = user.disabledAt !== null;
  const date = (value: string) => format.dateTime(new Date(value), { dateStyle: "medium", timeStyle: "short" });
  const failure = action === "link" ? createLink : update;

  function ask(next: Action): void {
    setDone(null);
    setAction(next);
  }

  function close(): void {
    setAction(null);
    update.reset();
    createLink.reset();
  }

  function confirm(): void {
    if (!action) return;
    if (action === "link") {
      createLink.mutate(
        { userId: user.id },
        {
          onSuccess: (next) => {
            setLink(next);
            close(); // también vacía la mutación, que lleva el enlace
          },
        },
      );
      return;
    }
    update.mutate(
      { userId: user.id, ...CHANGES[action] },
      {
        onSuccess: async ({ user: updated, revoked }) => {
          close();
          // Un enlace a la vista deja de servir al desactivar la cuenta.
          if (action === "disable") setLink(null);
          if (updated.isSelf && !updated.isInstanceAdmin) {
            // Fuera de `/admin` sin pasar por «no encontrado»: `/` vuelve a leer la sesión, ya caducada.
            await router.navigate({ to: "/", replace: true });
            return;
          }
          setDone(
            action === "disable"
              ? t("core.admin.users.doneDisabled", revoked)
              : t({ enable: "core.admin.users.doneEnabled", grant: "core.admin.users.doneGranted", revoke: "core.admin.users.doneRevoked", removeTwoFactor: "core.admin.users.done2fa" }[action]),
          );
        },
      },
    );
  }

  return (
    <>
      <header className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold wrap-anywhere">{user.name}</h2>
        <AdminUserBadges user={user} />
      </header>
      {/* Siempre montado: un lector de pantalla anuncia el resultado. */}
      <output className="text-sm font-medium empty:hidden" data-testid="admin-user-done">
        {done}
      </output>
      {link ? <AdminPasswordLinkCard key={link.url} title={t("core.admin.link.titleReset", { name: user.name })} name={user.name} link={link} onDone={() => setLink(null)} /> : null}
      <Card title={t("core.admin.users.dataTitle")}>
        <dl>
          <Fact label={t("core.admin.users.email")}>{user.email ?? t("core.admin.users.noEmail")}</Fact>
          <Fact label={t("core.admin.users.createdAt")}>{date(user.createdAt)}</Fact>
          <Fact label={t("core.admin.users.lastSeenLabel")}>{user.lastSeenAt ? date(user.lastSeenAt) : t("core.admin.users.neverSeen")}</Fact>
          {user.disabledAt ? <Fact label={t("core.admin.users.disabledAt")}>{date(user.disabledAt)}</Fact> : null}
          <Fact label={t("core.admin.users.twoFactor")}>{t(user.twoFactorEnabled ? "core.admin.users.twoFactorOn" : "core.admin.users.twoFactorOff")}</Fact>
          <Fact label={t("core.admin.users.households")}>{user.householdCount}</Fact>
          <Fact label={t("core.admin.users.devices")}>{user.deviceCount}</Fact>
          <Fact label={t("core.admin.users.apiKeys")}>{user.apiKeyCount}</Fact>
        </dl>
      </Card>
      <Card title={t("core.admin.users.accessTitle")}>
        {disabled ? (
          <p className="text-sm text-muted">{t("core.admin.users.disabledFirst")}</p>
        ) : (
          <ActionRow hint={t("core.admin.users.linkHint")}>
            <Button variant="secondary" onClick={() => ask("link")}>
              {t("core.admin.users.linkAction")}
            </Button>
          </ActionRow>
        )}
        {user.twoFactorEnabled ? (
          <ActionRow hint={t("core.admin.users.remove2faHint")}>
            <Button variant="secondary" onClick={() => ask("removeTwoFactor")}>
              {t("core.admin.users.remove2fa")}
            </Button>
          </ActionRow>
        ) : null}
      </Card>
      {user.chatProfile === undefined ? null : <AdminChatCard user={user} profile={user.chatProfile} />}
      <DevicesCard user={user} />
      {/* Con la cuenta desactivada solo se puede quitar, no dar. */}
      {user.isInstanceAdmin || !disabled ? (
        <Card title={t("core.admin.users.roleTitle")}>
          <ActionRow hint={user.isInstanceAdmin ? t("core.admin.users.admin") : t("core.admin.users.grantHint")}>
            <Button variant="secondary" onClick={() => ask(user.isInstanceAdmin ? "revoke" : "grant")}>
              {t(user.isInstanceAdmin ? "core.admin.users.revoke" : "core.admin.users.grant")}
            </Button>
          </ActionRow>
        </Card>
      ) : null}
      <Card title={t("core.admin.users.statusTitle")}>
        {user.isSelf ? (
          <p className="text-sm text-muted">{t("core.admin.users.selfDisable")}</p>
        ) : (
          <ActionRow hint={t(disabled ? "core.admin.users.enableHint" : "core.admin.users.disableHint")}>
            <Button variant={disabled ? "primary" : "danger"} onClick={() => ask(disabled ? "enable" : "disable")}>
              {t(disabled ? "core.admin.users.enable" : "core.admin.users.disable")}
            </Button>
          </ActionRow>
        )}
      </Card>
      <ConfirmDialog
        open={action !== null && !needsConfirmation(failure.error)}
        title={confirmation.title}
        confirmLabel={confirmation.confirm}
        cancelLabel={t("common.cancel")}
        danger={confirmation.danger}
        pending={update.isPending || createLink.isPending}
        onCancel={close}
        onConfirm={confirm}
      >
        {confirmation.body}
        {failure.isError ? <ErrorNote error={failure.error} testId="admin-user-error" /> : null}
      </ConfirmDialog>
      <AdminConfirmDialog error={failure.error} onConfirmed={confirm} onCancel={close} />
    </>
  );
}

/** Una cuenta (RF-NUC-18, `/admin/users/{userId}`): datos, acceso, dispositivos y administración. */
export function AdminUserPage({ userId }: { userId: string }) {
  const t = useTranslations();
  const query = useAdminUser(userId);
  return (
    <div className="flex flex-col gap-4" data-testid="admin-user">
      <Link to="/admin/users" className="flex min-h-11 items-center gap-2 self-start text-sm text-muted hover:text-text">
        <Icon name="ChevronLeft" />
        {t("core.admin.users.back")}
      </Link>
      {query.data ? <UserDetail user={query.data} /> : <QueryNote query={query} />}
    </div>
  );
}
