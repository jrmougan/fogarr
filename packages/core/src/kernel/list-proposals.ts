import { z } from "zod";
import { openEnum } from "../lib/open-enum";

// Propuestas a listas (docs/spec/01-nucleo.md, RF-NUC-170 y RF-NUC-171; RF-LIS-36): el estado y la
// forma de una propuesta. Aquí y no en el contrato porque la réplica de Listas (`domain/`, que no
// puede depender del contrato de rutas) valida con este mismo esquema; el contrato lo reexporta.

export const LIST_PROPOSAL_STATUSES = ["PENDING", "ACCEPTED", "DISMISSED"] as const;
export type ListProposalStatus = (typeof LIST_PROPOSAL_STATUSES)[number];
/** Como el nombre de un elemento de Listas. */
export const LIST_PROPOSAL_TEXT_MAX = 120;
export const LIST_PROPOSAL_QUANTITY_MAX = 40;
export const LIST_PROPOSAL_NOTE_MAX = 500;

/**
 * Una propuesta. `source` (la entidad que la originó) es `null` para quien no tiene acceso a su
 * módulo; el texto lo ve cualquiera que lea Listas. `item` (el elemento creado al aceptarla) es
 * `null` si no se aceptó o si quien pregunta no ve ese elemento (una lista privada ajena).
 */
export const listProposalSchema = z.object({
  id: z.string(),
  source: z.object({ moduleId: z.string(), entityType: z.string(), entityId: z.string() }).nullable(),
  text: z.string(),
  quantity: z.string().nullable(),
  note: z.string().nullable(),
  status: openEnum(LIST_PROPOSAL_STATUSES),
  item: z.object({ moduleId: z.string(), entityType: z.string(), entityId: z.string() }).nullable(),
  createdByMemberId: z.string().nullable(),
  decidedByMemberId: z.string().nullable(),
  decidedAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type ListProposal = z.infer<typeof listProposalSchema>;
