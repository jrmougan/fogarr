import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useContacts } from "@fogarr/core/client";
import { useCareSheet, useHealthRecord } from "@fogarr/module-pets/client/use-printables";
import type { CareSheet, HealthRecord, Medication } from "@fogarr/module-pets/domain/types";
import { can, type HouseholdView } from "@/core/household";
import { useRoutineText, useScheduleText } from "../components/care-text";
import { PetsPage } from "../components/page";
import { AlertsSection, IdentificationSection, PrintContact, PrintSection, PrintSheet } from "../components/print-sheet";
import { DataRow, Loaded, useEnumLabel, useFormat } from "../components/shared";

function MedicationList({ household, items, title }: { household: HouseholdView; items: readonly Medication[]; title: string }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const schedule = useScheduleText();
  const { date } = useFormat(household);
  return (
    <PrintSection title={title} testId="print-medications">
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li key={item.id} className="text-sm break-inside-avoid">
            <strong>{item.name}</strong>
            {item.status === "ACTIVE" ? null : ` · ${label("medicationStatus", item.status)}`}
            <span className="block">{[item.dose, schedule(item), item.route, item.withFood === null ? null : t(`pets.medications.food.${item.withFood ? "yes" : "no"}`)].filter(Boolean).join(" · ")}</span>
            <span className="block text-muted">{t(item.endDate ? "pets.print.fromTo" : "pets.print.from", { from: date(item.startDate), to: item.endDate ? date(item.endDate) : "" })}</span>
            {item.instructions ? <span className="block whitespace-pre-line">{item.instructions}</span> : null}
          </li>
        ))}
      </ul>
    </PrintSection>
  );
}

/** Tabla de la cartilla. En el móvil se desplaza ella, no la página; en papel cabe entera. */
function RecordTable({ caption, headers, rows }: { caption: string; headers: readonly string[]; rows: ReadonlyArray<{ id: string; cells: ReadonlyArray<string | null> }> }) {
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col" className="border-b border-border py-1 pr-3 font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="break-inside-avoid" data-testid="print-row">
              {row.cells.map((cell, index) => (
                <td key={headers[index]} className="border-b border-border py-1 pr-3 align-top">
                  {cell ?? "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HealthRecordSheet({ household, data }: { household: HouseholdView; data: HealthRecord }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date } = useFormat(household);
  const none = <p className="text-sm text-muted">{t("pets.print.none")}</p>;
  const optional = (value: string | null) => (value ? date(value) : null);
  return (
    <PrintSheet household={household} pet={data.pet} title={t("pets.print.healthRecord")}>
      {data.truncated ? <p className="text-sm font-medium">{t("pets.print.truncated")}</p> : null}
      <IdentificationSection household={household} pet={data.pet} />
      <AlertsSection pet={data.pet} />
      <PrintSection title={t("pets.print.vaccinations")} testId="print-vaccinations">
        {data.vaccinations.length === 0 ? none : (
          <RecordTable
            caption={t("pets.print.vaccinations")}
            headers={[t("pets.common.date"), t("pets.vaccinations.name"), t("pets.vaccinations.productName"), t("pets.vaccinations.batchNumber"), t("pets.vaccinations.validUntilDate"), t("pets.vaccinations.administeredBy")]}
            rows={data.vaccinations.map((item) => ({ id: item.id, cells: [date(item.administeredOn), item.name, item.productName, item.batchNumber, optional(item.validUntilDate), item.administeredBy ?? item.contact?.name ?? null] }))}
          />
        )}
      </PrintSection>
      <PrintSection title={t("pets.print.dewormings")} testId="print-dewormings">
        {data.dewormings.length === 0 ? none : (
          <RecordTable
            caption={t("pets.print.dewormings")}
            headers={[t("pets.common.date"), t("pets.dewormings.type"), t("pets.dewormings.productName"), t("pets.dewormings.protectedUntilDate")]}
            rows={data.dewormings.map((item) => ({ id: item.id, cells: [date(item.administeredOn), label("dewormingType", item.type), item.productName, optional(item.protectedUntilDate)] }))}
          />
        )}
      </PrintSection>
      {data.medications.length > 0 ? <MedicationList household={household} items={data.medications} title={t("pets.print.treatments")} /> : null}
    </PrintSheet>
  );
}

/** Cartilla para imprimir (RF-MAS-23), sin costes. */
export function HealthRecordPrintPage({ household, petId }: { household: HouseholdView; petId: string }) {
  const t = useTranslations();
  const record = useHealthRecord(household.id, petId);
  return (
    <PetsPage household={household} back={{ petId, name: record.data?.pet.name, tab: "health" }} testId="health-record-page">
      <Loaded query={record} notFound={t("pets.common.missing")}>{(data) => <HealthRecordSheet household={household} data={data} />}</Loaded>
    </PetsPage>
  );
}

/** El habitual y los de urgencias de la agenda del hogar. */
function VetSection({ household, data }: { household: HouseholdView; data: CareSheet }) {
  const t = useTranslations();
  const primary = data.pet.primaryVetContact;
  const list = useContacts(household.id, { kind: "vetEmergency" }, { enabled: can(household, "core.contact.read") });
  const emergency = (list.data?.pages ?? []).flatMap((page) => page.items).filter((contact) => contact.id !== primary?.id);
  if (!primary && emergency.length === 0) return null;
  return (
    <PrintSection title={t("pets.print.vets")} testId="print-vets">
      <dl className="flex flex-col gap-1">
        {primary ? <PrintContact label={t("pets.form.primaryVet")} contact={primary} /> : null}
        {emergency.map((contact) => (
          <PrintContact key={contact.id} label={t("pets.print.emergencyVet")} contact={contact} />
        ))}
      </dl>
    </PrintSection>
  );
}

function CareSheetSheet({ household, data }: { household: HouseholdView; data: CareSheet }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const routine = useRoutineText();
  const { pet, diet, careTasks, medications, insurance } = data;
  let food: ReactNode = null;
  if (diet) {
    food = (
      <PrintSection title={t("pets.print.diet")} testId="print-diet">
        <dl className="flex flex-col gap-1">
          <DataRow label={t("pets.print.food")}>{[diet.foodName, diet.brand, label("foodType", diet.foodType)].filter(Boolean).join(" · ")}</DataRow>
          <DataRow label={t("pets.print.dailyAmount")}>{diet.dailyAmountGrams === null ? null : t("pets.print.grams", { grams: diet.dailyAmountGrams })}</DataRow>
          <DataRow label={t("pets.print.meals")}>{[diet.mealsPerDay === null ? null : t("pets.print.mealsPerDay", { count: diet.mealsPerDay }), diet.mealTimes.join(", ")].filter(Boolean).join(" · ")}</DataRow>
          <DataRow label={t("pets.common.notes")}>{diet.notes}</DataRow>
        </dl>
      </PrintSection>
    );
  }
  return (
    <PrintSheet household={household} pet={pet} title={t("pets.print.careSheet")}>
      <AlertsSection pet={pet} />
      {food}
      {careTasks.length > 0 ? (
        <PrintSection title={t("pets.care.routines")} testId="print-routines">
          <ul className="flex flex-col gap-1">
            {careTasks.map((task) => (
              <li key={task.id} className="text-sm break-inside-avoid">
                <strong>{task.title}</strong> · {routine(task)}
              </li>
            ))}
          </ul>
        </PrintSection>
      ) : null}
      {medications.length > 0 ? <MedicationList household={household} items={medications} title={t("pets.medications.title")} /> : null}
      <VetSection household={household} data={data} />
      {insurance.length > 0 ? (
        <PrintSection title={t("pets.nav.insurance")} testId="print-insurance">
          <dl className="flex flex-col gap-1">
            {insurance.map((policy, index) => (
              <DataRow key={`${index}:${policy.insurerName}`} label={policy.insurerName}>
                {[policy.policyNumber ? t("pets.print.policyNumber", { number: policy.policyNumber }) : null, policy.claimsPhone ? t("pets.print.claims", { phone: policy.claimsPhone }) : null].filter(Boolean).join(" · ") || "—"}
              </DataRow>
            ))}
          </dl>
        </PrintSection>
      ) : null}
      <IdentificationSection household={household} pet={pet} />
      {pet.notes ? (
        <PrintSection title={t("pets.common.notes")}>
          <p className="text-sm whitespace-pre-line">{pet.notes}</p>
        </PrintSection>
      ) : null}
    </PrintSheet>
  );
}

/** Ficha para quien la cuida unos días (RF-MAS-122), sin costes. */
export function CareSheetPage({ household, petId }: { household: HouseholdView; petId: string }) {
  const t = useTranslations();
  const sheet = useCareSheet(household.id, petId);
  return (
    <PetsPage household={household} back={{ petId, name: sheet.data?.pet.name }} testId="care-sheet-page">
      <Loaded query={sheet} notFound={t("pets.common.missing")}>{(data) => <CareSheetSheet household={household} data={data} />}</Loaded>
    </PetsPage>
  );
}
