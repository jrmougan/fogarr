import { useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useCreatePairing, useDevices, useRemoveDevice, useServerMeta } from "@fogarr/core/client";
import type { Device, PairingCreated } from "@fogarr/core/contract";
import { buildPairQrContent, formatPairingCode, isDevicePlatform } from "@fogarr/core/kernel";
import { errorText } from "@/core/api";
import { Button, Card, ConfirmDialog, QrCode } from "@/ui";

/** Mientras hay un código en pantalla, la lista se vuelve a pedir cada 2 segundos para ver llegar el dispositivo. */
const POLL_MS = 2000;

/**
 * El código recién creado (RF-NUC-154): el QR con `fogarr://pair?server=…&code=…` y el
 * mismo código en texto para teclearlo. Es la única vez que se ve; al caducar se retira.
 */
function PairingCard({ pairing, onExpired, onClose }: { pairing: PairingCreated; onExpired(): void; onClose(): void }) {
  const t = useTranslations();
  useEffect(() => {
    const remaining = new Date(pairing.expiresAt).getTime() - Date.now();
    const timer = window.setTimeout(onExpired, Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [pairing.expiresAt, onExpired]);

  return (
    <Card title={t("core.devices.addTitle")}>
      <div className="flex flex-col items-center gap-3" data-testid="device-pairing">
        <p className="text-sm text-muted">{t("core.devices.addIntro")}</p>
        <QrCode value={buildPairQrContent(pairing.serverUrl, pairing.code)} label={t("core.devices.qrAlt")} />
        <p className="text-center text-sm text-muted">{t("core.devices.codeLabel")}</p>
        <code className="text-2xl font-semibold tracking-widest" data-testid="device-pairing-code">
          {formatPairingCode(pairing.code)}
        </code>
        <p className="text-center text-sm text-muted">
          {t("core.devices.serverLabel")}: <code data-testid="device-pairing-server">{pairing.serverUrl}</code>
        </p>
        <Button variant="secondary" onClick={onClose}>
          {t("core.devices.close")}
        </Button>
      </div>
    </Card>
  );
}

function DeviceItem({ device, onRevoke }: { device: Device; onRevoke(device: Device): void }) {
  const t = useTranslations();
  const format = useFormatter();
  // Enumerado abierto: una plataforma que esta web no conoce no rompe la lista.
  const platform = isDevicePlatform(device.platform) ? t(`core.devices.platforms.${device.platform}`) : t("core.devices.platformUnknown");
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-device={device.id}>
      <span className="flex flex-1 flex-col">
        <span className="font-medium">{device.name}</span>
        <span className="text-sm text-muted">{t("core.devices.summary", { platform, version: device.appVersion })}</span>
        <span className="text-sm text-muted">
          {device.lastSeenAt
            ? t("core.devices.lastSeen", { date: format.dateTime(new Date(device.lastSeenAt), { dateStyle: "medium", timeStyle: "short" }) })
            : t("core.devices.neverSeen")}
          {" · "}
          {t(device.pushEnabled ? "core.devices.pushOn" : "core.devices.pushOff")}
        </span>
      </span>
      <Button variant="secondary" onClick={() => onRevoke(device)} aria-label={t("core.devices.revokeOf", { name: device.name })}>
        {t("core.devices.revoke")}
      </Button>
    </li>
  );
}

/**
 * Dispositivos de la cuenta (RF-NUC-154 y RF-NUC-156, `/account/devices`): la lista de los
 * emparejados, desvincular cada uno y «Añadir dispositivo», que genera un código de un solo
 * uso y lo enseña como QR. El código vive solo en el estado de esta pantalla.
 */
export function AccountDevicesPage() {
  const t = useTranslations();
  const meta = useServerMeta();
  const create = useCreatePairing();
  const remove = useRemoveDevice();
  const [pairing, setPairing] = useState<PairingCreated | null>(null);
  const [expired, setExpired] = useState(false);
  const [paired, setPaired] = useState<string | null>(null);
  const [target, setTarget] = useState<Device | null>(null);
  const { data, isPending, isError } = useDevices({ refetchInterval: pairing ? POLL_MS : false });
  const items = data?.items ?? [];
  // `false` solo si el servidor lo dice: uno que aún no anuncia el campo sí deja emparejar.
  const pairingEnabled = meta.data?.features.devicePairing !== false;

  // Dispositivos que ya estaban cuando se pidió el código: el primero que no esté es el nuevo.
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!pairing || !data || known.current === null) return;
    const added = data.items.find((device) => !known.current?.has(device.id));
    if (!added) return;
    known.current = null;
    setPairing(null);
    setPaired(added.name);
  }, [pairing, data]);

  function add(): void {
    if (create.isPending) return;
    setExpired(false);
    setPaired(null);
    create.mutate(
      {},
      {
        onSuccess: (created) => {
          known.current = new Set(items.map((device) => device.id));
          setPairing(created);
        },
      },
    );
  }

  function closePairing(): void {
    known.current = null;
    setPairing(null);
  }

  function closeRevoke(): void {
    setTarget(null);
    remove.reset();
  }

  return (
    <div className="flex flex-col gap-4" data-testid="account-devices">
      <p className="text-sm text-muted">{t("core.devices.intro")}</p>
      {pairing ? (
        <PairingCard
          key={pairing.code}
          pairing={pairing}
          onClose={closePairing}
          onExpired={() => {
            closePairing();
            setExpired(true);
          }}
        />
      ) : pairingEnabled ? (
        <Button className="self-start" onClick={add} disabled={create.isPending} data-testid="device-add">
          {create.isPending ? t("core.devices.adding") : t(expired ? "core.devices.newCode" : "core.devices.add")}
        </Button>
      ) : (
        <p className="text-sm text-muted" data-testid="device-pairing-disabled">
          {t("core.devices.disabled")}
        </p>
      )}
      {expired && !pairing ? (
        <output className="text-sm text-muted" data-testid="device-pairing-expired">
          {t("core.devices.expired")}
        </output>
      ) : null}
      {paired ? (
        <output className="text-sm text-muted" data-testid="device-paired">
          {t("core.devices.paired", { name: paired })}
        </output>
      ) : null}
      {create.isError ? (
        <p role="alert" className="text-sm text-danger" data-testid="device-add-error">
          {errorText(create.error) ?? t("core.server.unreachable")}
        </p>
      ) : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-muted">{t("core.devices.listTitle")}</h2>
        {isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {isError ? (
          <p role="alert" className="text-sm text-danger">
            {t("core.server.unreachable")}
          </p>
        ) : null}
        {data && items.length === 0 ? (
          <p className="text-sm text-muted" data-testid="devices-empty">
            {t("core.devices.empty")}
          </p>
        ) : null}
        <ul className="flex flex-col gap-2" data-testid="devices-list">
          {items.map((device) => (
            <DeviceItem key={device.id} device={device} onRevoke={setTarget} />
          ))}
        </ul>
      </section>
      <ConfirmDialog
        open={target !== null}
        title={t("core.devices.revokeTitle", { name: target?.name ?? "" })}
        confirmLabel={t("core.devices.revoke")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={closeRevoke}
        onConfirm={() => {
          if (target) remove.mutate({ deviceId: target.id }, { onSuccess: closeRevoke });
        }}
      >
        <p>{t("core.devices.revokeBody")}</p>
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {errorText(remove.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
