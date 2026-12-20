import type { CalendarFeedCreated, CalendarFeedCreateInput, CalendarFeedListOutput, CalendarFeedRevokeOutput } from "@fogarr/core/contract";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";

// Feeds ICS (RF-NUC-105). PENDIENTE de implementar.

export interface FeedDownload {
  /** `text/calendar; charset=utf-8`. */
  file: File;
}

export async function listCalendarFeeds(ctx: HouseholdContext): Promise<CalendarFeedListOutput> {
  void ctx;
  throw new Error("TODO(core/calendar): listCalendarFeeds");
}

export async function createCalendarFeed(ctx: HouseholdContext, input: CalendarFeedCreateInput): Promise<CalendarFeedCreated> {
  void ctx;
  void input;
  throw new Error("TODO(core/calendar): createCalendarFeed");
}

export async function revokeCalendarFeed(ctx: HouseholdContext, feedId: string): Promise<CalendarFeedRevokeOutput> {
  void ctx;
  void feedId;
  throw new Error("TODO(core/calendar): revokeCalendarFeed");
}

/** Descarga pública: el token (`fgc_….ics`) es la credencial. Cualquier fallo de acceso, 404. */
export async function downloadCalendarFeed(token: string, request: { clientIp: string | null; now: Date }): Promise<FeedDownload> {
  void token;
  void request;
  throw new Error("TODO(core/calendar): downloadCalendarFeed");
}

/** Efectos de una baja (RF-NUC-39): borra los feeds del miembro en ese hogar, en la transacción de la baja. */
export async function deleteMemberCalendarFeeds(tx: TenantDb, memberId: string): Promise<void> {
  void tx;
  void memberId;
  throw new Error("TODO(core/calendar): deleteMemberCalendarFeeds");
}
