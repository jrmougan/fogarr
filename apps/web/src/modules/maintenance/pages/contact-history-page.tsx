import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useContactHistory } from "@fogarr/module-maintenance/client/use-reports";
import { telHref, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { ContractRow } from "../components/contract-row";
import { InterventionRow } from "../components/intervention-row";
import { IssueRow } from "../components/issue-row";
import { ChildPage } from "../components/page";
import { actionLinkClass, EmptyState, PagedList, useFormat, useMemberName } from "../components/shared";

/** Lo hecho con un contacto de la agenda (`/contacts/{contactId}`, RF-MAN-44): trabajos, incidencias, contratos y total. */
export function ContactHistoryPage({ household, contactId }: { household: HouseholdView; contactId: string }) {
  const t = useTranslations();
  const { money } = useFormat();
  const today = useToday(household.timezone);
  const memberName = useMemberName(household.id);
  const history = useContactHistory(household.id, contactId);
  const pages = history.data?.pages ?? [];
  // El contacto, sus contratos y el total vienen iguales en cada página.
  const first = pages[0];
  const items = pages.flatMap((page) => page.items);
  return (
    <ChildPage household={household} parent={can(household, "maintenance.intervention.read") ? "history" : "issues"} title={first ? t("maintenance.contactHistory.title", { name: first.contact.name }) : t("maintenance.tabs.history")} testId="contact-history-page">
      {first ? (
        <>
          <div className="flex flex-wrap gap-x-4">
            {first.contact.phone ? (
              <a href={telHref(first.contact.phone)} className={actionLinkClass}>
                {t("maintenance.common.call")}
              </a>
            ) : null}
            {can(household, "core.contact.read") ? (
              <Link to="/h/$householdId/contacts/$contactId" params={{ householdId: household.id, contactId }} className={actionLinkClass}>
                {t("maintenance.contactHistory.openContact")}
              </Link>
            ) : null}
          </div>
          {first.totalPaidCents === null ? null : (
            <p className="font-medium" data-testid="contact-total">
              {t("maintenance.contactHistory.total", { amount: money(first.totalPaidCents, first.currency) })}
            </p>
          )}
          {first.contracts.length > 0 ? (
            <section className="flex flex-col gap-2" data-testid="contact-contracts">
              <h2 className="text-base font-semibold">{t("maintenance.nav.contracts")}</h2>
              <ul className="flex flex-col gap-2">
                {first.contracts.map((contract) => (
                  <ContractRow key={contract.id} householdId={household.id} contract={contract} today={today} />
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}
      <PagedList query={history} isEmpty={items.length === 0} empty={<EmptyState text={t("maintenance.contactHistory.empty")} testId="contact-history-empty" />}>
        <ul className="flex flex-col gap-2">
          {items.map(({ intervention, issue }) =>
            intervention ? (
              <InterventionRow key={intervention.id} householdId={household.id} intervention={intervention} memberName={memberName} />
            ) : issue ? (
              <IssueRow key={issue.id} household={household} issue={issue} memberName={memberName} />
            ) : null,
          )}
        </ul>
      </PagedList>
    </ChildPage>
  );
}
