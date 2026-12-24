import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useApiKeys, useCreateApiKey, useHouseholds, useRemoveApiKey } from "@fogarr/core/client";
import type { ApiKey, ApiKeyCreated } from "@fogarr/core/contract";
import { API_KEY_DEFAULT_EXPIRY_DAYS, API_KEY_EXPIRY_DAYS, API_KEY_NAME_MAX_LENGTH, type ApiKeyExpiryDays } from "@fogarr/core/kernel";
import { failureText } from "@/core/api";
import { Button, Card, ConfirmDialog, SelectField, TextField } from "@/ui";
import { Badge } from "./admin-parts";

const ALL_HOUSEHOLDS = "";

function CreateApiKeyForm({ onCreated }: { onCreated(created: ApiKeyCreated): void }) {
  const t = useTranslations();
  const create = useCreateApiKey();
  const households = useHouseholds();
  const [name, setName] = useState("");
  const [days, setDays] = useState<ApiKeyExpiryDays>(API_KEY_DEFAULT_EXPIRY_DAYS);
  const [readOnly, setReadOnly] = useState(false);
  const [householdId, setHouseholdId] = useState(ALL_HOUSEHOLDS);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (create.isPending) return;
    create.mutate(
      { name, expiresInDays: days, readOnly, ...(householdId === ALL_HOUSEHOLDS ? {} : { householdId }) },
      {
        onSuccess: (created) => {
          setName("");
          onCreated(created);
        },
      },
    );
  }

  return (
    <Card title={t("core.apiKeys.createTitle")}>
      <form className="flex flex-col gap-3" onSubmit={submit} data-testid="api-key-form">
        <TextField
          label={t("core.apiKeys.name")}
          hint={t("core.apiKeys.nameHint")}
          name="api-key-name"
          required
          maxLength={API_KEY_NAME_MAX_LENGTH}
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <SelectField
          label={t("core.apiKeys.expiry")}
          name="api-key-expiry"
          value={String(days)}
          onChange={(event) => setDays(API_KEY_EXPIRY_DAYS.find((option) => String(option) === event.target.value) ?? API_KEY_DEFAULT_EXPIRY_DAYS)}
          options={API_KEY_EXPIRY_DAYS.map((option) => ({ value: String(option), label: t("core.apiKeys.expiryDays", { days: option }) }))}
        />
        <SelectField
          label={t("core.apiKeys.scope")}
          hint={t("core.apiKeys.scopeHint")}
          name="api-key-scope"
          value={householdId}
          onChange={(event) => setHouseholdId(event.target.value)}
          options={[{ value: ALL_HOUSEHOLDS, label: t("core.apiKeys.scopeAll") }, ...(households.data?.items ?? []).map((household) => ({ value: household.id, label: household.name }))]}
        />
        <SelectField
          label={t("core.apiKeys.access")}
          hint={t(readOnly ? "core.apiKeys.accessReadHint" : "core.apiKeys.accessWriteHint")}
          name="api-key-access"
          value={readOnly ? "read" : "write"}
          onChange={(event) => setReadOnly(event.target.value === "read")}
          options={[
            { value: "write", label: t("core.apiKeys.accessWrite") },
            { value: "read", label: t("core.apiKeys.accessRead") },
          ]}
        />
        {create.isError ? (
          <p role="alert" className="text-sm text-danger" data-testid="api-key-create-error">
            {failureText(create.error, t)}
          </p>
        ) : null}
        <Button type="submit" className="self-start" disabled={create.isPending}>
          {create.isPending ? t("core.apiKeys.creating") : t("core.apiKeys.create")}
        </Button>
      </form>
    </Card>
  );
}

/** Configuración genérica de un cliente MCP (la forma `mcpServers` que admiten la mayoría), ya rellena. */
export function mcpClientConfig(origin: string, key: string): string {
  return JSON.stringify({ mcpServers: { fogarr: { type: "http", url: `${origin}/api/mcp`, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);
}

/**
 * La clave recién creada (RF-NUC-140): es la ÚNICA vez que se ve. Vive solo en el estado de
 * la pantalla; al pulsar «Ya la he guardado» (o al salir de la página) desaparece del navegador.
 */
function CreatedKey({ created, onDone }: { created: ApiKeyCreated; onDone(): void }) {
  const t = useTranslations();
  const [copied, setCopied] = useState<"key" | "config" | null>(null);
  const config = mcpClientConfig(window.location.origin, created.key);
  async function copy(what: "key" | "config"): Promise<void> {
    try {
      await navigator.clipboard.writeText(what === "key" ? created.key : config);
      setCopied(what);
    } catch {
      setCopied(null); // sin permiso de portapapeles: el texto se puede seleccionar a mano
    }
  }
  return (
    <Card title={t("core.apiKeys.createdTitle", { name: created.name })}>
      <div className="flex flex-col gap-3" data-testid="api-key-created">
        <p className="text-sm text-muted">{t("core.apiKeys.createdOnce")}</p>
        <TextField
          label={t("core.apiKeys.key")}
          value={created.key}
          readOnly
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => event.target.select()}
          data-testid="api-key-value"
        />
        <p className="text-sm text-muted">
          {t("core.apiKeys.usage")} <code>Authorization: Bearer {created.prefix}…</code>
        </p>
        <section className="flex flex-col gap-2" aria-labelledby="mcp-config-title">
          <h3 id="mcp-config-title" className="text-sm font-semibold">
            {t("core.apiKeys.mcpTitle")}
          </h3>
          <p className="text-sm text-muted">{t(created.readOnly ? "core.apiKeys.mcpHintReadOnly" : "core.apiKeys.mcpHint")}</p>
          <pre className="whitespace-pre-wrap break-all rounded-card border border-border p-3 text-xs" aria-labelledby="mcp-config-title" data-testid="api-key-mcp-config">
            {config}
          </pre>
        </section>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" onClick={() => void copy("key")}>
            {t("core.apiKeys.copy")}
          </Button>
          <Button variant="secondary" onClick={() => void copy("config")}>
            {t("core.apiKeys.mcpCopy")}
          </Button>
          <Button onClick={onDone} data-testid="api-key-done">
            {t("core.apiKeys.done")}
          </Button>
          <output className="text-sm text-muted">{copied === "key" ? t("core.apiKeys.copied") : copied === "config" ? t("core.apiKeys.mcpCopied") : ""}</output>
        </div>
      </div>
    </Card>
  );
}

function ApiKeyItem({ apiKey, onRevoke }: { apiKey: ApiKey; onRevoke(apiKey: ApiKey): void }) {
  const t = useTranslations();
  const format = useFormatter();
  const day = (value: string) => format.dateTime(new Date(value), { dateStyle: "medium" });
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-api-key={apiKey.id} data-expired={apiKey.expired}>
      <span className="flex flex-1 flex-col">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          <span>
            {apiKey.name} · <code>{apiKey.prefix}…</code>
            {apiKey.expired ? ` · ${t("core.apiKeys.expired")}` : ""}
          </span>
          {apiKey.readOnly ? <Badge>{t("core.apiKeys.readOnly")}</Badge> : null}
        </span>
        <span className="text-sm text-muted">{!apiKey.household ? t("core.apiKeys.scopeAll") : apiKey.household.name ? t("core.apiKeys.scopeOf", { household: apiKey.household.name }) : t("core.apiKeys.scopeClosed")}</span>
        <span className="text-sm text-muted">
          {t(apiKey.expired ? "core.apiKeys.summaryExpired" : "core.apiKeys.summary", { created: day(apiKey.createdAt), expires: day(apiKey.expiresAt) })}
        </span>
        <span className="text-sm text-muted">
          {apiKey.lastUsedAt
            ? t("core.apiKeys.lastUsed", { date: format.dateTime(new Date(apiKey.lastUsedAt), { dateStyle: "medium", timeStyle: "short" }) })
            : t("core.apiKeys.neverUsed")}
        </span>
      </span>
      <Button variant="secondary" onClick={() => onRevoke(apiKey)} aria-label={t("core.apiKeys.revokeOf", { name: apiKey.name })}>
        {t("core.apiKeys.revoke")}
      </Button>
    </li>
  );
}

/**
 * Claves de API de la cuenta (RF-NUC-140, `/account/api-keys`): crear una (nombre, caducidad,
 * hogar opcional y si solo lee, RF-NUC-141), verla UNA vez (con la configuración para un cliente MCP), la lista de las
 * activas y revocar cada una.
 */
export function AccountApiKeysPage() {
  const t = useTranslations();
  const { data, isPending, isError, error } = useApiKeys();
  const remove = useRemoveApiKey();
  const [created, setCreated] = useState<ApiKeyCreated | null>(null);
  const [target, setTarget] = useState<ApiKey | null>(null);
  const items = data?.items ?? [];

  function closeRevoke(): void {
    setTarget(null);
    remove.reset();
  }

  return (
    <div className="flex flex-col gap-4" data-testid="account-api-keys">
      <p className="text-sm text-muted">{t("core.apiKeys.intro")}</p>
      {created ? <CreatedKey key={created.id} created={created} onDone={() => setCreated(null)} /> : <CreateApiKeyForm onCreated={setCreated} />}
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-muted">{t("core.apiKeys.listTitle")}</h2>
        {isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {isError ? (
          <p role="alert" className="text-sm text-danger">
            {failureText(error, t)}
          </p>
        ) : null}
        {data && items.length === 0 ? (
          <p className="text-sm text-muted" data-testid="api-keys-empty">
            {t("core.apiKeys.empty")}
          </p>
        ) : null}
        <ul className="flex flex-col gap-2" data-testid="api-keys-list">
          {items.map((apiKey) => (
            <ApiKeyItem key={apiKey.id} apiKey={apiKey} onRevoke={setTarget} />
          ))}
        </ul>
      </section>
      <ConfirmDialog
        open={target !== null}
        title={t("core.apiKeys.revokeTitle", { name: target?.name ?? "" })}
        confirmLabel={t("core.apiKeys.revoke")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={closeRevoke}
        onConfirm={() => {
          if (target) remove.mutate({ keyId: target.id }, { onSuccess: closeRevoke });
        }}
      >
        <p>{t("core.apiKeys.revokeBody")}</p>
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {failureText(remove.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
