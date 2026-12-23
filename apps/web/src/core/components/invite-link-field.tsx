import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button, TextField } from "@/ui";

/** Un enlace de invitación recién creado, para copiarlo a mano: es la única vez que se ve el token. */
export function InviteLinkField({ link }: { link: string }) {
  const t = useTranslations();
  const [copied, setCopied] = useState(false);
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false); // sin permiso de portapapeles: el campo se puede seleccionar a mano
    }
  }
  return (
    <>
      <TextField label={t("core.invite.link")} value={link} readOnly onFocus={(event) => event.target.select()} data-testid="invite-link" />
      <div className="flex items-center gap-3">
        <Button variant="secondary" onClick={() => void copy()}>
          {t("core.invite.copy")}
        </Button>
        <output className="text-sm text-muted">{copied ? t("core.invite.copied") : ""}</output>
      </div>
    </>
  );
}
