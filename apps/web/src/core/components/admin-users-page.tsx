import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useAdminUsers, useCreateAdminUser } from "@fogarr/core/client";
import type { AdminUser, AdminUserCreated } from "@fogarr/core/contract";
import { Button, Card, Icon, TextField } from "@/ui";
import { AdminConfirmDialog, needsConfirmation } from "./admin-confirm-dialog";
import { Badge, ErrorNote, LoadMore, QueryNote } from "./admin-parts";
import { AdminPasswordLinkCard } from "./admin-password-link-card";

function CreateUserForm({ onCreated, onCancel }: { onCreated(created: AdminUserCreated): void; onCancel(): void }) {
  const t = useTranslations();
  const create = useCreateAdminUser();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");

  function submit(event?: FormEvent<HTMLFormElement>): void {
    event?.preventDefault();
    if (create.isPending) return;
    create.mutate(
      { name: name.trim(), email: email.trim() },
      {
        onSuccess: (created) => {
          onCreated(created);
          create.reset(); // la respuesta lleva el enlace: que no quede en la mutación
        },
      },
    );
  }

  return (
    <Card title={t("core.admin.users.createTitle")}>
      <form className="flex flex-col gap-3" onSubmit={submit} data-testid="admin-user-form">
        <p className="text-sm text-muted">{t("core.admin.users.createIntro")}</p>
        <TextField label={t("core.admin.users.name")} name="admin-user-name" autoComplete="off" required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
        <TextField label={t("core.admin.users.email")} name="admin-user-email" type="email" autoComplete="off" required value={email} onChange={(event) => setEmail(event.target.value)} />
        {create.isError && !needsConfirmation(create.error) ? <ErrorNote error={create.error} testId="admin-user-form-error" /> : null}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={create.isPending || name.trim() === "" || email.trim() === ""}>
            {t(create.isPending ? "core.admin.users.creating" : "core.admin.users.create")}
          </Button>
          <Button variant="secondary" onClick={onCancel} disabled={create.isPending}>
            {t("common.cancel")}
          </Button>
        </div>
      </form>
      <AdminConfirmDialog error={create.error} onConfirmed={submit} onCancel={() => create.reset()} />
    </Card>
  );
}

/** Estado de una cuenta en etiquetas de texto. */
export function AdminUserBadges({ user }: { user: AdminUser }) {
  const t = useTranslations();
  return (
    <span className="flex flex-wrap gap-1" data-testid="admin-user-badges">
      {user.disabledAt ? <Badge tone="danger">{t("core.admin.users.disabled")}</Badge> : <Badge>{t("core.admin.users.active")}</Badge>}
      {user.isInstanceAdmin ? <Badge>{t("core.admin.users.admin")}</Badge> : null}
      {user.pendingPassword ? <Badge>{t("core.admin.users.pending")}</Badge> : null}
      {user.isSelf ? <Badge>{t("core.admin.users.you")}</Badge> : null}
    </span>
  );
}

function UserItem({ user }: { user: AdminUser }) {
  const t = useTranslations();
  const format = useFormatter();
  return (
    <li>
      <Link
        to="/admin/users/$userId"
        params={{ userId: user.id }}
        className="flex min-h-11 items-center gap-3 rounded-card border border-border bg-surface p-3 hover:bg-background"
        data-user={user.id}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-medium wrap-anywhere">{user.name}</span>
          <span className="text-sm wrap-anywhere text-muted">{user.email ?? t("core.admin.users.noEmail")}</span>
          <span className="text-sm text-muted">
            {user.lastSeenAt ? t("core.admin.users.lastSeen", { date: format.dateTime(new Date(user.lastSeenAt), { dateStyle: "medium", timeStyle: "short" }) }) : t("core.admin.users.neverSeen")}
          </span>
          <AdminUserBadges user={user} />
        </span>
        <Icon name="ChevronRight" className="shrink-0 text-muted" />
      </Link>
    </li>
  );
}

/** Cuentas de la instancia (RF-NUC-18, `/admin/users`): buscar, abrir una y crear otra. */
export function AdminUsersPage() {
  const t = useTranslations();
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<AdminUserCreated | null>(null);
  const query = useAdminUsers(search);
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="flex flex-col gap-4" data-testid="admin-users">
      {created ? (
        <AdminPasswordLinkCard title={t("core.admin.link.titleNew", { name: created.user.name })} name={created.user.name} link={created.link} onDone={() => setCreated(null)} />
      ) : creating ? (
        <CreateUserForm
          onCancel={() => setCreating(false)}
          onCreated={(next) => {
            setCreating(false);
            setCreated(next);
          }}
        />
      ) : (
        <Button className="self-start" onClick={() => setCreating(true)}>
          <Icon name="Plus" />
          {t("core.admin.users.create")}
        </Button>
      )}
      <search>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(text.trim());
          }}
        >
          <div className="min-w-0 flex-1 basis-56">
            <TextField label={t("core.admin.users.search")} type="search" maxLength={100} autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} />
          </div>
          <Button type="submit" variant="secondary">
            {t("core.admin.users.searchSubmit")}
          </Button>
          {search ? (
            <Button
              variant="ghost"
              onClick={() => {
                setText("");
                setSearch("");
              }}
            >
              {t("core.admin.users.clear")}
            </Button>
          ) : null}
        </form>
      </search>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-muted">{t("core.admin.users.list")}</h2>
        {query.data && !query.isError ? null : <QueryNote query={query} />}
        {query.data && items.length === 0 ? (
          <output className="text-sm text-muted">{t("core.admin.users.empty")}</output>
        ) : null}
        <ul className="flex flex-col gap-2" data-testid="admin-users-list">
          {items.map((user) => (
            <UserItem key={user.id} user={user} />
          ))}
        </ul>
        <LoadMore query={query} />
      </section>
    </div>
  );
}
