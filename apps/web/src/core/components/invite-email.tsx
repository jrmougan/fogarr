import type { ComponentProps } from "react";
import { useTranslations } from "use-intl";
import { useServerMeta } from "@fogarr/core/client";
import { failureText, retryAfterMinutes } from "@/core/api";
import { TextField } from "@/ui";

// Lo que comparten las dos pantallas que crean una invitación al enviarla por correo (RF-NUC-49).

/** Lo que se enseña una sola vez tras crear; `email`, si se pidió enviarla. */
export interface CreatedInvite {
  link: string;
  email: string | null;
  sent: boolean;
}

/** ¿Envía correo esta instancia? Si no, el campo no se ofrece. */
export function useInviteByMail(): boolean {
  return useServerMeta().data?.features?.mail === true;
}

export function InviteEmailField(props: Pick<ComponentProps<"input">, "ref" | "value" | "onChange" | "disabled">) {
  const t = useTranslations();
  return (
    <TextField
      label={t("core.invite.email")}
      hint={t("core.invite.emailHint")}
      type="email"
      inputMode="email"
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      {...props}
    />
  );
}

/** Por qué no se ha creado; `email`, si se pidió enviarla: entonces el límite es el de envíos. */
export function InviteError({ error, email, testId }: { error: unknown; email: string | undefined; testId?: string }) {
  const t = useTranslations();
  const minutes = retryAfterMinutes(error);
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId}>
      {minutes !== null && email ? t("core.invite.emailWait", { minutes }) : failureText(error, t)}
    </p>
  );
}

/** Si el correo ha salido o no. El enlace se enseña siempre, aparte. */
export function InviteEmailNote({ email, sent }: Pick<CreatedInvite, "email" | "sent">) {
  const t = useTranslations();
  if (!email) return null;
  return (
    <p role={sent ? "status" : "alert"} className={sent ? "text-sm font-medium wrap-anywhere" : "text-sm text-danger"} data-testid="invite-email">
      {sent ? t("core.invite.emailSent", { email }) : t("core.invite.emailFailed")}
    </p>
  );
}
