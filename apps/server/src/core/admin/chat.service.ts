import type { AdminChatTestOutput } from "@fogarr/core/contract";
import { FeatureDisabledError, PolicyError, RateLimitedError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { getRootDb } from "@/core/db/root";
import { requireInstanceAdmin } from "@/core/instance";
import { ChatError, chatTranslator, isChatActive, sendChat } from "@/core/notifications";
import { consumeRateLimit, TEST_CHAT_RULE } from "@/core/rate-limit";
import type { AdminCall } from "./config";
import { userNotFound } from "./users-read";

/** Aviso de prueba por Telegram a una cuenta (RF-NUC-178). Que no salga es una respuesta, no un error. */
export async function sendTestChat(call: AdminCall, userId: string): Promise<AdminChatTestOutput> {
  const byUserId = await requireInstanceAdmin(call.actor);
  if (!isChatActive()) throw new FeatureDisabledError("Esta instancia no envía avisos a Hermes");
  const user = await getRootDb().selectFrom("core_user").select(["chatProfile", "locale"]).where("id", "=", userId).where("isGuest", "=", false).executeTakeFirst();
  if (!user) throw userNotFound();
  if (user.chatProfile === null) throw new PolicyError("CHAT_PROFILE_MISSING", "La cuenta no tiene un perfil asignado");
  const verdict = await consumeRateLimit(`admin-chat-test:${byUserId}`, TEST_CHAT_RULE, call.now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados avisos de prueba", { retryAfterSeconds: verdict.retryAfterSeconds });
  try {
    await sendChat({ profile: user.chatProfile, deliveryId: `test:${createId()}`, createdAt: new Date(), text: `🔔 ${chatTranslator(user.locale)("core.notifications.chat.test")}` });
    return { sent: true, error: null };
  } catch (error) {
    if (!(error instanceof ChatError)) throw error;
    return { sent: false, error: error.code };
  }
}
