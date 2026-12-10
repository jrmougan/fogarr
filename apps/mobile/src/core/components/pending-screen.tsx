import { Alert, View } from "react-native";
import { Stack } from "expo-router";
import { useFormatter, useTranslations } from "use-intl";
import type { OutboxEntry } from "@/core/db";
import { entryLabel, failureReason, useOutbox, type MessageRef } from "@/core/outbox";
import { Button, Card, Screen, Text } from "@/ui";

function EntryCard({ entry, progress }: { entry: OutboxEntry; progress: number | undefined }) {
  const t = useTranslations();
  const format = useFormatter();
  const outbox = useOutbox();
  const say = (message: MessageRef) => t(message.key, message.values);
  const reason = failureReason(entry, (key) => t.has(key));
  const retryAt = entry.status === "PENDING" && entry.nextAttemptAt ? new Date(entry.nextAttemptAt) : null;

  function confirmDiscard() {
    Alert.alert(t("core.outbox.discardTitle"), t("core.outbox.discardBody"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("core.outbox.discard"), style: "destructive", onPress: () => void outbox.discard(entry.id) },
    ]);
  }

  return (
    <Card title={say(entryLabel(entry))}>
      <Text variant="muted">{format.dateTime(new Date(entry.createdAt), { dateStyle: "medium", timeStyle: "short" })}</Text>
      <Text variant={entry.status === "FAILED" ? "danger" : "body"} testID={`pending-status-${entry.id}`}>
        {entry.status === "SENDING"
          ? progress !== undefined
            ? t("core.outbox.progress", { percent: Math.round(progress * 100) })
            : t("core.outbox.statusSending")
          : entry.status === "FAILED"
            ? t("core.outbox.statusFailed")
            : t("core.outbox.statusPending")}
      </Text>
      {reason ? <Text variant={entry.status === "FAILED" ? "danger" : "muted"}>{say(reason)}</Text> : null}
      {entry.attempts > 0 ? <Text variant="muted">{t("core.outbox.attempts", { count: entry.attempts })}</Text> : null}
      {retryAt ? (
        <Text variant="muted">{t("core.outbox.retryAt", { time: format.dateTime(retryAt, { timeStyle: "short" }) })}</Text>
      ) : null}
      {entry.status === "SENDING" ? null : (
        <View style={{ gap: 8 }}>
          {entry.status === "FAILED" ? <Button label={t("core.outbox.retry")} onPress={() => outbox.retry(entry.id)} testID={`pending-retry-${entry.id}`} /> : null}
          <Button label={t("core.outbox.discard")} variant="secondary" onPress={confirmDiscard} testID={`pending-discard-${entry.id}`} />
        </View>
      )}
    </Card>
  );
}

/**
 * «Pendientes» (`/pending`, RF-NUC-162): las escrituras de este dispositivo que aún no han
 * llegado al servidor, con su estado y el motivo del último fallo; reintentar las fallidas,
 * descartar cualquiera que no se esté enviando y «Enviar ahora».
 * PENDIENTE: «editar» (ninguna escritura que se encola hoy tiene nada que editar).
 */
export default function PendingScreen() {
  const t = useTranslations();
  const outbox = useOutbox();
  return (
    <Screen edges={["bottom"]}>
      <Stack.Screen options={{ headerShown: true, title: t("core.outbox.title"), headerBackTitle: t("common.back") }} />
      <Text variant="muted">{t("core.outbox.intro")}</Text>
      {!outbox.active ? <Text variant="muted">{t("core.outbox.unavailable")}</Text> : null}
      {outbox.active && outbox.entries.length === 0 ? <Text testID="pending-empty">{t("core.outbox.empty")}</Text> : null}
      {outbox.counts.pending > 0 ? <Button label={t("core.outbox.sendNow")} onPress={outbox.flushNow} testID="pending-send-now" /> : null}
      {outbox.entries.map((entry) => (
        <EntryCard key={entry.id} entry={entry} progress={outbox.progress[entry.id]} />
      ))}
    </Screen>
  );
}
