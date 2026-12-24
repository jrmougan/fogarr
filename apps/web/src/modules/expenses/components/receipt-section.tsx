import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useTranslations } from "use-intl";
import { useUploadAttachment } from "@fogarr/core/client";
import type { Member } from "@fogarr/core/contract";
import type { ReceiptReview, ReceiptScanner } from "@fogarr/module-expenses/client/use-receipt";
import type { ReceiptScan } from "@fogarr/module-expenses/domain/types";
import { attachmentUrl, prepareImage } from "@/core/attachments";
import { useQuickActionRepeat } from "@/core/household";
import { Button, Card, cn } from "@/ui";
import { useMoney } from "./use-money";

/** Líneas que enseña la confirmación antes de «…y N más» (RF-GAS-24). */
const PREVIEW_LINES = 8;

const cellClass =
  "min-h-11 rounded-card border border-border bg-background px-2 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-[invalid=true]:border-danger";
const chipClass =
  "min-h-9 rounded-full border border-border px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-on-primary";

export interface ReceiptSectionProps {
  householdId: string;
  currency: string;
  /** `false`: sin OCR; el botón de escaneo se sustituye por «Adjuntar foto del ticket» (RF-GAS-31). */
  ocrEnabled: boolean;
  /** En edición se ofrece además la galería (RF-GAS-21). */
  editing: boolean;
  scanner: ReceiptScanner;
  review: ReceiptReview;
  /** Participantes del gasto, en orden canónico: a ellos se pueden asignar las líneas. */
  participants: Member[];
  selfMemberId: string;
  /** Imagen del ticket del gasto (ya aceptada), o `null`. */
  attachmentId: string | null;
  onAttachment(attachmentId: string | null): void;
  /** «Usar estos datos»: el formulario rellena importe, fecha, categoría y descripción. */
  onUse(scan: ReceiptScan): void;
  /** «Descartar» una lectura (además de olvidarla aquí): la hecha en segundo plano se descarta también en el servidor. */
  onDiscard?(scan: ReceiptScan): void;
  /** La lectura que se enseña la hizo el servidor en segundo plano (RF-GAS-75 CA2). */
  storedScanId?: string | null;
  amountCents: number | null;
  /** Reparto «Por líneas»: la diferencia con el importe se prorratea (RF-GAS-27). */
  itemized: boolean;
  onUseLinesTotal(): void;
  /** Al abrir, el ticket a la vista y el foco en su botón: basta un toque (el navegador no abre la cámara sin él). */
  focusPhoto?: boolean;
}

function showPhotoButton(button: HTMLButtonElement | null): void {
  button?.focus({ preventScroll: true });
  button?.scrollIntoView?.({ block: "center" });
}

/**
 * Ticket de un gasto: foto, lectura por OCR con confirmación y desglose editable con
 * asignación a personas. Es el MISMO componente en el alta y en la edición (RF-GAS-32):
 * mismos mensajes, misma confirmación, mismo reintento y mismo cálculo.
 */
export function ReceiptSection(props: ReceiptSectionProps) {
  const t = useTranslations();
  const { money, date } = useMoney();
  const { scanner, review, participants, currency } = props;
  const upload = useUploadAttachment();
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const photoButton = useRef<HTMLButtonElement>(null);
  const section = useRef<HTMLDivElement>(null);
  const { focusPhoto = false, ocrEnabled } = props;
  // Con `ocrEnabled`: si se sabe después de abrir, el botón cambia por el de escanear.
  useEffect(() => {
    if (focusPhoto) showPhotoButton(photoButton.current);
  }, [focusPhoto, ocrEnabled]);
  // Otra vez «Escanear ticket» estando aquí: se abre ya la cámara o el selector. Con una lectura en
  // marcha no hay botón: se enseña cómo va. La vista y el foco, cuando la hoja ya se ha cerrado.
  useQuickActionRepeat("expenses.scanReceipt", () => {
    if (!scanner.busy) camera.current?.click();
    setTimeout(() => (photoButton.current ? showPhotoButton(photoButton.current) : section.current?.scrollIntoView?.({ block: "center" })));
  });
  const [bulk, setBulk] = useState<string[] | null>(null);

  async function choose(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const chosen = event.target.files?.[0];
    // Se vacía para que elegir otra vez la MISMA foto vuelva a dispararlo.
    event.target.value = "";
    if (!chosen || scanner.busy) return;
    // Una sola subida, reducida en el navegador (RF-GAS-21); el OCR trabaja sobre ese adjunto.
    const send = async () => upload.mutateAsync({ householdId: props.householdId, file: await prepareImage(chosen) });
    if (props.ocrEnabled) {
      await scanner.start(send);
    } else {
      const attachmentId = await scanner.attach(send);
      if (attachmentId) props.onAttachment(attachmentId);
    }
  }

  function usePhotoOnly(): void {
    if (scanner.attachmentId) props.onAttachment(scanner.attachmentId);
    scanner.reset();
  }

  const scan = scanner.phase === "done" ? scanner.scan : null;
  const failure = scanner.phase === "failed" ? scanner.failure : null;
  const failureText = () => {
    if (!failure) return null;
    if (failure.cause === "rateLimit" && failure.retryAfterSeconds) return t("expenses.receipt.failure.rateLimitWait", { minutes: Math.max(1, Math.ceil(failure.retryAfterSeconds / 60)) });
    return t(`expenses.receipt.failure.${failure.cause}`);
  };
  const linesTotal = review.summary.linesTotalCents;
  const difference = props.amountCents === null ? null : props.amountCents - linesTotal;
  const assignable = participants.length > 1;

  return (
    <Card title={t("expenses.receipt.title")}>
      <div ref={section} className="flex flex-col gap-4" data-testid="receipt-section">
        {/* ---- Foto y lectura ---- */}
        <input ref={camera} type="file" className="sr-only" tabIndex={-1} aria-hidden="true" accept="image/*" capture="environment" onChange={(event) => void choose(event)} data-testid="receipt-camera" />
        <input ref={gallery} type="file" className="sr-only" tabIndex={-1} aria-hidden="true" accept="image/*" onChange={(event) => void choose(event)} data-testid="receipt-file" />

        {props.attachmentId ? (
          <div className="flex flex-wrap items-center gap-3" data-testid="receipt-image">
            <a href={attachmentUrl(props.householdId, props.attachmentId)} target="_blank" rel="noreferrer" className="shrink-0">
              <img src={attachmentUrl(props.householdId, props.attachmentId, "thumb")} alt={t("expenses.receipt.imageAlt")} className="size-20 rounded-card border border-border object-cover" />
            </a>
            <Button variant="ghost" onClick={() => props.onAttachment(null)} disabled={scanner.busy} data-testid="receipt-remove-image">
              {t("expenses.receipt.removeImage")}
            </Button>
          </div>
        ) : null}

        {scanner.busy ? (
          <div className="flex flex-col gap-2" data-testid="receipt-progress">
            <output className="text-sm">{t(scanner.phase === "uploading" ? "expenses.receipt.uploading" : "expenses.receipt.reading")}</output>
            {/* Sin `value`: indeterminado. Nunca un porcentaje inventado (RF-GAS-28 CA2). */}
            <progress className="h-2 w-full" aria-label={t("expenses.receipt.reading")} />
            {scanner.phase === "reading" ? (
              <Button variant="secondary" className="self-start" onClick={scanner.cancel} data-testid="receipt-cancel">
                {t("common.cancel")}
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {props.ocrEnabled ? (
              <>
                <Button ref={photoButton} variant="secondary" onClick={() => camera.current?.click()} data-testid="receipt-scan">
                  {t("expenses.receipt.scan")}
                </Button>
                {props.editing ? (
                  <Button variant="ghost" onClick={() => gallery.current?.click()} data-testid="receipt-gallery">
                    {t("expenses.receipt.gallery")}
                  </Button>
                ) : null}
              </>
            ) : (
              <Button ref={photoButton} variant="secondary" onClick={() => gallery.current?.click()} data-testid="receipt-attach">
                {t("expenses.receipt.attach")}
              </Button>
            )}
          </div>
        )}

        {failure ? (
          <div className="flex flex-col gap-2 rounded-card border border-border p-3" role="alert" data-testid="receipt-failure" data-cause={failure.cause}>
            <p className="text-sm text-danger">{failureText()}</p>
            <p className="text-sm text-muted">{t("expenses.receipt.failure.manual")}</p>
            <div className="flex flex-wrap gap-2">
              {/* Reintenta la lectura del MISMO adjunto, sin volver a subir la foto (RF-GAS-28 CA1). */}
              {!failure.upload && failure.cause !== "notConfigured" && failure.cause !== "image" ? (
                <Button variant="secondary" onClick={() => void scanner.retry()} data-testid="receipt-retry">
                  {t("common.retry")}
                </Button>
              ) : null}
              {!failure.upload && scanner.attachmentId && failure.cause !== "image" ? (
                <Button variant="ghost" onClick={usePhotoOnly} data-testid="receipt-photo-only">
                  {t("expenses.receipt.usePhoto")}
                </Button>
              ) : null}
              <Button variant="ghost" onClick={scanner.reset}>
                {t("expenses.receipt.discard")}
              </Button>
            </div>
          </div>
        ) : null}

        {/* ---- Confirmación: nada se rellena hasta que el usuario lo acepta (RF-GAS-24) ---- */}
        {scan && scan.status === "EMPTY" ? (
          <div className="flex flex-col gap-2 rounded-card border border-border p-3" data-testid="receipt-empty">
            <output className="text-sm font-medium">{t("expenses.receipt.empty")}</output>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => void scanner.retry()}>
                {t("common.retry")}
              </Button>
              <Button variant="ghost" onClick={usePhotoOnly}>
                {t("expenses.receipt.usePhoto")}
              </Button>
              <Button variant="ghost" onClick={scanner.reset}>
                {t("expenses.receipt.discard")}
              </Button>
            </div>
          </div>
        ) : null}
        {scan && scan.status !== "EMPTY" ? (
          <section className="flex flex-col gap-3 rounded-card border border-primary p-3" aria-label={t("expenses.receipt.detected")} data-testid="receipt-detected">
            <h3 className="font-semibold">{t("expenses.receipt.detected")}</h3>
            {props.storedScanId && scan.id === props.storedScanId ? (
              <p className="text-sm text-muted" data-testid="receipt-stored-hint">
                {t("expenses.receipt.reviewHint")}
              </p>
            ) : null}
            {scan.status === "PARTIAL" ? (
              <p className="text-sm text-danger" data-testid="receipt-partial">
                {t("expenses.receipt.partial")}
              </p>
            ) : null}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {scan.store ? (
                <>
                  <dt className="text-muted">{t("expenses.receipt.store")}</dt>
                  <dd className="break-words">{scan.store}</dd>
                </>
              ) : null}
              {scan.date ? (
                <>
                  <dt className="text-muted">{t("expenses.form.date")}</dt>
                  <dd>{date(scan.date)}</dd>
                </>
              ) : null}
              <dt className="text-muted">{t("expenses.receipt.productsLabel")}</dt>
              <dd>{t("expenses.receipt.products", { count: scan.lines.length })}</dd>
              <dt className="text-muted">{t("expenses.receipt.ticketTotal")}</dt>
              <dd className="tabular-nums">{money(scan.totalCents, currency)}</dd>
              <dt className="text-muted">{t("expenses.receipt.linesTotal")}</dt>
              <dd className="tabular-nums">{money(scan.linesTotalCents, currency)}</dd>
            </dl>
            <ul className="flex flex-col gap-1 text-sm" data-testid="receipt-detected-lines">
              {scan.lines.slice(0, PREVIEW_LINES).map((line, index) => (
                <li key={index} className="flex justify-between gap-3">
                  <span className="min-w-0 break-words">{line.description || "—"}</span>
                  <span className="tabular-nums">{money(line.totalCents, currency)}</span>
                </li>
              ))}
              {scan.lines.length > PREVIEW_LINES ? <li className="text-muted">{t("expenses.receipt.more", { count: scan.lines.length - PREVIEW_LINES })}</li> : null}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => {
                  props.onUse(scan);
                  scanner.reset();
                }}
                data-testid="receipt-use"
              >
                {t("expenses.receipt.use")}
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  props.onDiscard?.(scan);
                  scanner.reset();
                }}
                data-testid="receipt-discard"
              >
                {t("expenses.receipt.discard")}
              </Button>
            </div>
          </section>
        ) : null}

        {/* ---- Desglose editable (RF-GAS-25) y asignación a personas (RF-GAS-26) ---- */}
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t("expenses.receipt.lines")}</h3>
          {review.lines.length === 0 ? <p className="text-sm text-muted">{t("expenses.receipt.noLines")}</p> : null}
          <ul className="flex flex-col gap-2" data-testid="receipt-lines">
            {review.lines.map((line, index) => {
              const n = index + 1;
              const invalid = review.summary.invalidKeys.includes(line.key);
              return (
                <li key={line.key} className={cn("flex flex-col gap-2 rounded-card border p-2", invalid ? "border-danger" : "border-border")} data-testid="receipt-line" data-line={line.description}>
                  <div className="flex flex-wrap items-center gap-2">
                    {assignable ? (
                      <input
                        type="checkbox"
                        className="size-5 accent-primary"
                        aria-label={t("expenses.receipt.selectLine", { n })}
                        checked={review.selected.includes(line.key)}
                        onChange={() => review.toggleSelected(line.key)}
                      />
                    ) : null}
                    <input
                      className={cn(cellClass, "min-w-32 flex-1")}
                      aria-label={t("expenses.receipt.field.description", { n })}
                      value={line.description}
                      maxLength={200}
                      onChange={(event) => review.setField(line.key, "description", event.target.value)}
                    />
                    <input
                      className={cn(cellClass, "w-16 text-right")}
                      aria-label={t("expenses.receipt.field.quantity", { n })}
                      inputMode="decimal"
                      value={line.quantity}
                      onChange={(event) => review.setField(line.key, "quantity", event.target.value)}
                    />
                    <input
                      className={cn(cellClass, "w-20 text-right")}
                      aria-label={t("expenses.receipt.field.unitPrice", { n })}
                      inputMode="text"
                      value={line.unitPrice}
                      onChange={(event) => review.setField(line.key, "unitPrice", event.target.value)}
                    />
                    <input
                      className={cn(cellClass, "w-24 text-right font-medium")}
                      aria-label={t("expenses.receipt.field.total", { n })}
                      aria-invalid={invalid}
                      inputMode="text"
                      value={line.total}
                      onChange={(event) => review.setField(line.key, "total", event.target.value)}
                    />
                    <Button variant="ghost" aria-label={t("expenses.receipt.removeLine", { n })} onClick={() => review.remove(line.key)}>
                      ✕
                    </Button>
                  </div>
                  {assignable ? (
                    <fieldset className="flex min-w-0 flex-wrap items-center gap-2" aria-label={t("expenses.receipt.assignees", { n })}>
                      {participants.map((member) => (
                        <button
                          key={member.id}
                          type="button"
                          className={chipClass}
                          aria-pressed={line.assignees.includes(member.id)}
                          aria-label={t("expenses.receipt.assignTo", { n, name: member.displayName })}
                          onClick={() => review.toggleAssignee(line.key, member.id)}
                        >
                          {member.displayName}
                        </button>
                      ))}
                      {line.assignees.length === 0 ? (
                        <span className="text-sm text-muted" data-testid="receipt-line-common">
                          {t("expenses.receipt.common")}
                        </span>
                      ) : null}
                    </fieldset>
                  ) : null}
                </li>
              );
            })}
          </ul>

          {/* Selección múltiple: «Solo yo», «Todos» y «Asignar a…» de una vez (RF-GAS-26 CA5). */}
          {assignable && review.selected.length > 0 ? (
            <div className="flex flex-col gap-2 rounded-card border border-primary p-3" data-testid="receipt-bulk">
              <p className="text-sm font-medium">{t("expenses.receipt.selectedCount", { count: review.selected.length })}</p>
              <div className="flex flex-wrap gap-2">
                {participants.some((member) => member.id === props.selfMemberId) ? (
                  <Button variant="secondary" onClick={() => review.assignSelected([props.selfMemberId])} data-testid="receipt-bulk-me">
                    {t("expenses.receipt.onlyMe")}
                  </Button>
                ) : null}
                <Button variant="secondary" onClick={() => review.assignSelected([])} data-testid="receipt-bulk-all">
                  {t("expenses.receipt.everyone")}
                </Button>
                <Button variant="secondary" onClick={() => setBulk(bulk === null ? [] : null)} aria-expanded={bulk !== null} data-testid="receipt-bulk-choose">
                  {t("expenses.receipt.assignChoose")}
                </Button>
              </div>
              {bulk !== null ? (
                <div className="flex flex-wrap items-center gap-2">
                  {participants.map((member) => (
                    <button
                      key={member.id}
                      type="button"
                      className={chipClass}
                      aria-pressed={bulk.includes(member.id)}
                      onClick={() => setBulk(bulk.includes(member.id) ? bulk.filter((id) => id !== member.id) : [...bulk, member.id])}
                    >
                      {member.displayName}
                    </button>
                  ))}
                  <Button
                    onClick={() => {
                      review.assignSelected(bulk);
                      setBulk(null);
                    }}
                    disabled={bulk.length === 0}
                    data-testid="receipt-bulk-apply"
                  >
                    {t("expenses.receipt.assignApply")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={review.addLine} data-testid="receipt-add-line">
              {t("expenses.receipt.addLine")}
            </Button>
            <Button variant="secondary" onClick={() => review.addDiscount(t("expenses.receipt.discountName"))} data-testid="receipt-add-discount">
              {t("expenses.receipt.addDiscount")}
            </Button>
            {assignable && review.lines.length > 1 ? (
              <Button variant="ghost" onClick={() => review.selectAll(review.selected.length !== review.lines.length)}>
                {t(review.selected.length === review.lines.length ? "expenses.receipt.selectNone" : "expenses.receipt.selectAll")}
              </Button>
            ) : null}
            {review.lines.length > 0 ? (
              <Button variant="ghost" onClick={review.clear} data-testid="receipt-clear">
                {t("expenses.receipt.clear")}
              </Button>
            ) : null}
          </div>

          {review.summary.invalidKeys.length > 0 ? (
            <p role="alert" className="text-sm text-danger" data-testid="receipt-invalid">
              {t("expenses.receipt.invalid")}
            </p>
          ) : null}

          {/* Los dos valores a la vista: nunca se infla el importe en silencio (RF-GAS-27 CA1). */}
          {review.lines.length > 0 ? (
            <div className="flex flex-col gap-1 text-sm" aria-live="polite" data-testid="receipt-footer">
              <p className="tabular-nums">
                {difference === null
                  ? t("expenses.receipt.footerLines", { lines: money(linesTotal, currency) })
                  : t("expenses.receipt.footer", { lines: money(linesTotal, currency), amount: money(props.amountCents ?? 0, currency), difference: money(difference, currency) })}
              </p>
              {difference !== null && difference !== 0 ? (
                <>
                  {props.itemized ? <p className="text-muted">{t("expenses.receipt.prorated")}</p> : null}
                  {linesTotal > 0 ? (
                    <Button variant="ghost" className="self-start" onClick={props.onUseLinesTotal} data-testid="receipt-use-sum">
                      {t("expenses.receipt.useSum")}
                    </Button>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}
          {review.lines.some((line) => line.assignees.some((id) => !participants.some((member) => member.id === id))) ? (
            <p className="text-sm text-danger">{t("expenses.receipt.strayAssignee")}</p>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
