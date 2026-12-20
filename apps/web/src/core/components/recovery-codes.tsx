import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Button, CheckboxField } from "@/ui";

/**
 * Códigos de recuperación recién generados (RF-NUC-15): es la ÚNICA vez que se ven. Viven
 * solo en el estado de la pantalla y no se sale de aquí sin marcar que se han guardado.
 */
export function RecoveryCodes({ codes, message, onDone }: { codes: readonly string[]; message: string; onDone(): void }) {
  const t = useTranslations();
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const [saved, setSaved] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const text = `${codes.join("\n")}\n`;

  useEffect(() => heading.current?.focus(), []);

  async function copyCodes(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopy("copied");
    } catch {
      setCopy("failed"); // sin permiso de portapapeles o por http://
    }
  }

  function download(): void {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = t("core.twoFactor.fileName");
    link.click();
    // El navegador lee el contenido después del clic: se libera en el turno siguiente.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="flex flex-col gap-3" data-testid="recovery-codes">
      <output className="text-sm text-success">{message}</output>
      <h3 ref={heading} tabIndex={-1} className="font-semibold">
        {t("core.twoFactor.codesTitle")}
      </h3>
      <p className="text-sm text-muted">{t("core.twoFactor.codesOnce")}</p>
      <ul className="grid grid-cols-2 gap-2 rounded-card border border-border bg-background p-3" data-testid="recovery-codes-list">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={() => void copyCodes()}>
          {t("core.twoFactor.copyCodes")}
        </Button>
        <Button variant="secondary" onClick={download}>
          {t("core.twoFactor.downloadCodes")}
        </Button>
        <output className="text-sm text-muted">
          {copy === "copied" ? t("core.twoFactor.codesCopied") : copy === "failed" ? t("core.twoFactor.copyFailed") : ""}
        </output>
      </div>
      <CheckboxField label={t("core.twoFactor.codesSaved")} name="codes-saved" checked={saved} onChange={(event) => setSaved(event.target.checked)} />
      <Button className="self-start" disabled={!saved} onClick={() => onDone()}>
        {t("core.twoFactor.done")}
      </Button>
    </div>
  );
}
