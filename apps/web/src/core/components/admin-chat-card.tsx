import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useSendTestChat, useUpdateAdminUser } from "@fogarr/core/client";
import { CHAT_ERROR_CODES, CHAT_PROFILE_PATTERN, type AdminUser } from "@fogarr/core/contract";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { errorCode, retryAfterMinutes } from "@/core/api";
import { Button, Card, TextField } from "@/ui";
import { AdminConfirmDialog, needsConfirmation } from "./admin-confirm-dialog";
import { ErrorNote } from "./admin-parts";

/** Perfil de Hermes que lleva los avisos de esta persona a Telegram (RF-NUC-178) y su aviso de prueba. */
export function AdminChatCard({ user, profile }: { user: AdminUser; profile: string | null }) {
  const t = useTranslations();
  const update = useUpdateAdminUser();
  const test = useSendTestChat();
  const [value, setValue] = useState(profile ?? "");
  const [invalid, setInvalid] = useState(false);
  const wait = retryAfterMinutes(test.error);

  function save(chatProfile: string | null): void {
    test.reset();
    update.mutate({ userId: user.id, chatProfile }, { onSuccess: ({ user: saved }) => setValue(saved.chatProfile ?? "") });
  }

  function submit(event: FormEvent): void {
    event.preventDefault();
    const next = value.trim();
    setInvalid(!CHAT_PROFILE_PATTERN.test(next));
    if (CHAT_PROFILE_PATTERN.test(next)) save(next);
  }

  const failed = test.data && !test.data.sent ? test.data.error : null;
  const taken = errorCode(update.error) === "CHAT_PROFILE_TAKEN";
  return (
    <Card title={t("core.admin.users.chat.title")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-3" data-testid="admin-chat">
        <TextField
          label={t("core.admin.users.chat.label")}
          hint={t("core.admin.users.chat.hint", { name: user.name })}
          error={invalid ? t("core.admin.users.chat.invalid") : taken ? t("core.admin.users.chat.taken") : undefined}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setInvalid(false);
          }}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={64}
        />
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={update.isPending}>
            {t("core.admin.users.chat.save")}
          </Button>
          {profile === null ? null : (
            <>
              <Button type="button" variant="secondary" disabled={test.isPending} onClick={() => test.mutate({ userId: user.id })}>
                {t(test.isPending ? "core.admin.users.chat.testing" : "core.admin.users.chat.test")}
              </Button>
              <Button type="button" variant="secondary" disabled={update.isPending} onClick={() => save(null)}>
                {t("core.admin.users.chat.remove")}
              </Button>
            </>
          )}
        </div>
      </form>
      {/* Siempre montado: un lector de pantalla anuncia el resultado. */}
      <output className="text-sm empty:hidden" data-testid="admin-chat-done">
        {test.data?.sent ? t("core.admin.users.chat.sent") : update.isSuccess && test.isIdle ? t(profile === null ? "core.admin.users.chat.removed" : "core.admin.users.chat.saved") : null}
      </output>
      {failed ? (
        <p role="alert" className="text-sm text-danger" data-testid="admin-chat-failed">
          {t("core.admin.users.chat.failed", { error: t(`core.admin.users.chat.errors.${isKnownValue(CHAT_ERROR_CODES, failed) ? failed : "UNEXPECTED"}`) })}
        </p>
      ) : null}
      {wait !== null ? (
        <p role="alert" className="text-sm text-danger">
          {t("core.admin.users.chat.wait", { minutes: wait })}
        </p>
      ) : test.isError ? (
        <ErrorNote error={test.error} />
      ) : null}
      {update.isError && !taken && !needsConfirmation(update.error) ? <ErrorNote error={update.error} /> : null}
      <AdminConfirmDialog error={update.error} onConfirmed={() => update.variables && update.mutate(update.variables)} onCancel={() => update.reset()} />
    </Card>
  );
}
