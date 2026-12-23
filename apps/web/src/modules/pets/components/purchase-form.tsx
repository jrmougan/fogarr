import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { runOutWithPurchase, type SupplyPurchaseDetail } from "@fogarr/module-pets/client/use-supply-form";
import { parseWhole } from "@fogarr/module-pets/client/supply-amounts";
import { useCreateSupplyPurchase } from "@fogarr/module-pets/client/use-supplies";
import type { Supply } from "@fogarr/module-pets/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, TextField } from "@/ui";
import { CostSection, useCostSection } from "./cost";
import { DateField, FormActions } from "./fields";
import { PendingFiles } from "./files";
import { useFormat } from "./shared";

/** «Comprado» (RF-MAS-92 y RF-MAS-111): hoy, un envase y el precio habitual ya puestos. */
export function PurchaseForm({ household, supply, onSaved, onCancel }: { household: HouseholdView; supply: Supply; onSaved(purchase: SupplyPurchaseDetail): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { day } = useFormat(household);
  const [purchasedOn, setPurchasedOn] = useState<string>(today);
  const [packagesText, setPackagesText] = useState("1");
  const [notes, setNotes] = useState("");
  const [receipts, setReceipts] = useState<readonly Attachment[]>([]);
  const [tried, setTried] = useState(false);
  // Reintentar tras un corte no apunta otra compra ni otro gasto.
  const [clientId] = useState(createId);
  const create = useCreateSupplyPurchase();
  const packages = parseWhole(packagesText, 1, 1_000);
  const usual = supply.usualPriceCents || null;
  const cost = useCostSection({ household, today, recordDate: purchasedOn, startsOn: usual !== null, proposedCents: usual === null ? null : usual * (packages ?? 1) });
  const validDate = isPlainDate(purchasedOn) && purchasedOn <= today;
  const runOutOn = validDate && packages !== null ? runOutWithPurchase(supply, purchasedOn, packages) : null;
  const problem = !validDate ? t("pets.supplies.problem.purchasedOn") : packages === null ? t("pets.supplies.problem.packages") : cost.problem;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (create.isPending) return;
    setTried(true);
    if (problem || packages === null) return;
    create.mutate(
      {
        householdId: household.id,
        id: clientId,
        supplyId: supply.id,
        purchasedOn,
        packages,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(receipts.length > 0 ? { receiptAttachmentIds: receipts.map((file) => file.id) } : {}),
        ...(cost.output ? { cost: cost.output } : {}),
      },
      { onSuccess: onSaved },
    );
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="purchase-form">
      <Card>
        <div className="grid gap-3 sm:grid-cols-2">
          <DateField label={t("pets.common.date")} value={purchasedOn} max={today} required onChange={setPurchasedOn} />
          <TextField label={t("pets.supplies.packages")} value={packagesText} inputMode="numeric" required autoComplete="off" onChange={(event) => setPackagesText(event.target.value)} />
        </div>
        {runOutOn ? (
          <output className="block text-sm font-medium" data-testid="purchase-run-out">
            {t("pets.supplies.willRunOut", { date: day(runOutOn) })}
          </output>
        ) : null}
      </Card>
      <Card title={t("pets.supplies.costAndReceipt")}>
        <CostSection cost={cost} />
        <h3 className="text-sm font-medium">{t("pets.supplies.receipt")}</h3>
        <p className="text-sm text-muted">{t("pets.supplies.receiptHint")}</p>
        <PendingFiles household={household} label={t("pets.supplies.addReceipt")} camera files={receipts} onChange={setReceipts} />
        <TextAreaField label={t("pets.common.notes")} value={notes} maxLength={2_000} onChange={(event) => setNotes(event.target.value)} />
      </Card>
      <FormActions problem={tried ? problem : null} error={create.error} pending={create.isPending} label={t("pets.supplies.savePurchase")} onCancel={onCancel} />
    </form>
  );
}
