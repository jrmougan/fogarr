import { useRouter } from "@tanstack/react-router";
import { useState, type MouseEvent } from "react";
import { useTranslations } from "use-intl";
import { useAcceptListProposal, useDismissListProposal, useListProposals, useResolvedEntities } from "@fogarr/core/client";
import type { ListProposal } from "@fogarr/core/contract";
import { entityRefKey, isModuleId, type EntityRef } from "@fogarr/core/kernel";
import { errorCode, errorText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button } from "@/ui";
import { AcceptProposalDialog, type AcceptValues } from "./accept-proposal-dialog";
import { canWriteHousehold } from "./read-only";

/** Origen de una propuesta, si es de un módulo que esta web conoce (`null`: no se puede ver). */
function sourceRef(proposal: ListProposal): EntityRef | null {
  const source = proposal.source;
  if (!source || !isModuleId(source.moduleId)) return null;
  return { moduleId: source.moduleId, entityType: source.entityType, entityId: source.entityId };
}

/**
 * Franja «N propuestas» (RF-LIS-36 CA6): lo que otros módulos proponen añadir a la compra. La
 * API devuelve la página vacía a quien no puede leer Listas, y sin propuestas no se pinta nada.
 * «Añadir» abre la confirmación y «Descartar» la retira sin tocar ninguna lista; los dos solo
 * para quien puede decidir y con el hogar en escritura.
 */
export function ProposalsStrip({ household, currentListId, onCreateList }: { household: HouseholdView; currentListId?: string; onCreateList?: () => void }) {
  const t = useTranslations();
  const router = useRouter();
  const proposals = useListProposals(household.id);
  const accept = useAcceptListProposal(household.id);
  const dismiss = useDismissListProposal(household.id);
  const [accepting, setAccepting] = useState<ListProposal | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const items = proposals.data?.items ?? [];
  const targets = proposals.data?.targets ?? [];
  const decide = (proposals.data?.canDecide ?? false) && canWriteHousehold(household);
  const refs = new Map<string, EntityRef>();
  for (const proposal of items) {
    const ref = sourceRef(proposal);
    if (ref) refs.set(entityRefKey(ref), ref);
  }
  // Si la resolución falla o tarda, las propuestas se pintan igual, sin origen.
  const resolved = useResolvedEntities(household.id, [...refs.values()]);
  const sources = new Map((resolved.data?.items ?? []).map((item) => [entityRefKey(item.ref as EntityRef), item]));

  const failureText = (error: unknown) =>
    errorCode(error) === "PROPOSAL_ALREADY_DECIDED" ? t("lists.proposals.alreadyDecided") : (errorText(error) ?? t("lists.proposals.error"));

  function open(event: MouseEvent<HTMLAnchorElement>, href: string): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    router.history.push(href);
  }

  function confirm(proposal: ListProposal, values: AcceptValues): void {
    const listName = targets.find((target) => target.listId === values.listId)?.name ?? "";
    accept.mutate(
      { proposalId: proposal.id, listId: values.listId, text: values.text, quantity: values.quantity },
      {
        onSuccess: () => {
          setAccepting(null);
          setNotice(t("lists.proposals.added", { name: values.text, list: listName }));
        },
      },
    );
  }

  if (items.length === 0) {
    return notice ? <output className="block text-sm text-muted">{notice}</output> : null;
  }

  return (
    <section className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3" aria-labelledby="list-proposals-title" data-testid="list-proposals">
      <h2 id="list-proposals-title" className="font-semibold">
        {t("lists.proposals.strip", { count: items.length })}
      </h2>
      <p className="text-sm text-muted">{t("lists.proposals.hint")}</p>
      <ul className="flex flex-col divide-y divide-border">
        {items.map((proposal) => {
          const ref = sourceRef(proposal);
          const source = ref ? sources.get(entityRefKey(ref)) : undefined;
          return (
            <li key={proposal.id} className="flex flex-wrap items-center gap-2 py-2" data-proposal={proposal.text}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">
                  {proposal.text}
                  {proposal.quantity ? <span className="ml-2 text-sm text-muted">{proposal.quantity}</span> : null}
                </span>
                {source ? (
                  <span className="text-sm text-muted">
                    {t("lists.proposals.from")}{" "}
                    <a href={source.href} onClick={(event) => open(event, source.href)} className="text-primary hover:underline">
                      {source.title}
                    </a>
                  </span>
                ) : null}
              </span>
              {decide ? (
                <span className="flex gap-2">
                  <Button
                    onClick={() => {
                      setFailure(null);
                      setNotice(null);
                      accept.reset();
                      setAccepting(proposal);
                    }}
                    aria-label={t("lists.proposals.addLabel", { name: proposal.text })}
                  >
                    {t("lists.proposals.add")}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={dismiss.isPending}
                    onClick={() => {
                      setFailure(null);
                      setNotice(null);
                      dismiss.mutate(proposal.id, { onError: (error) => setFailure(failureText(error)) });
                    }}
                    aria-label={t("lists.proposals.dismissLabel", { name: proposal.text })}
                  >
                    {t("lists.proposals.dismiss")}
                  </Button>
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {failure ? (
        <p role="alert" className="text-sm text-danger">
          {failure}
        </p>
      ) : null}
      {notice ? <output className="block text-sm text-muted">{notice}</output> : null}
      {accepting ? (
        <AcceptProposalDialog
          key={accepting.id}
          householdId={household.id}
          proposal={accepting}
          targets={targets}
          preferredListId={currentListId}
          canCreateList={canWriteHousehold(household) && can(household, "lists.list.create")}
          onCreateList={
            onCreateList
              ? () => {
                  setAccepting(null);
                  onCreateList();
                }
              : undefined
          }
          pending={accept.isPending}
          error={accept.error ? failureText(accept.error) : null}
          onConfirm={(values) => confirm(accepting, values)}
          onCancel={() => setAccepting(null)}
        />
      ) : null}
    </section>
  );
}
