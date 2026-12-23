import { useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { AdminPasswordLink } from "@fogarr/core/contract";
import { Button, Card, TextField } from "@/ui";

/**
 * Un enlace de un solo uso recién generado (RF-NUC-18): es la ÚNICA vez que se ve. Vive solo en el
 * estado de la pantalla: ni en la caché, ni en la URL, ni en el almacenamiento del navegador.
 */
export function AdminPasswordLinkCard({ title, name, link, onDone }: { title: string; name: string; link: AdminPasswordLink; onDone(): void }) {
  const t = useTranslations();
  const format = useFormatter();
  const [copy, setCopy] = useState<"copied" | "copyFailed" | null>(null);
  async function copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopy("copied");
    } catch {
      setCopy("copyFailed"); // sin permiso de portapapeles (p. ej. por http://)
    }
  }
  return (
    <Card title={title}>
      <div className="flex flex-col gap-3" data-testid="admin-password-link">
        <output className="text-sm font-medium">{t("core.admin.link.once")}</output>
        <TextField
          label={t("core.admin.link.field")}
          value={link.url}
          readOnly
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => event.target.select()}
          data-testid="admin-password-link-value"
        />
        <p className="text-sm text-muted">{t("core.admin.link.deliver", { name })}</p>
        <p className="text-sm text-muted">{t("core.admin.link.expires", { date: format.dateTime(new Date(link.expiresAt), { dateStyle: "long", timeStyle: "short" }) })}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => void copyLink()}>{t("core.admin.link.copy")}</Button>
          <Button variant="secondary" onClick={onDone}>
            {t("core.admin.link.done")}
          </Button>
          <output className="text-sm text-muted">{copy ? t(`core.admin.link.${copy}`) : ""}</output>
        </div>
      </div>
    </Card>
  );
}
