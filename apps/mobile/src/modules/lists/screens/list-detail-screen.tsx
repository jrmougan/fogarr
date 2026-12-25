import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, SectionList, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { useArchiveList, useClearChecked, useDeleteList, useResetList, useRestoreList, useUpdateList } from "@fogarr/module-lists/client/use-lists";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import type { MineFilter } from "@fogarr/module-lists/domain/ordering";
import type { ListItem, ListSnapshot } from "@fogarr/module-lists/domain/types";
import { useHouseholdId } from "@/core/household";
import { Button, Chip, Icon, Screen, Text, useTheme } from "@/ui";
import { ActionsSheet, type SheetAction } from "../components/actions-sheet";
import { errorMessage } from "../components/errors";
import { ItemRow } from "../components/item-row";
import { ItemSheet } from "../components/item-sheet";
import { ListFormSheet } from "../components/list-form-sheet";
import { OfflineNotice } from "../components/offline-notice";
import { QuickAdd } from "../components/quick-add";
import { useItemWrites, useListView } from "../data/hooks";
import { assignableMembers, itemSections, listPermissions, showMineFilter, type HouseholdFacts } from "../data/view";

/** Tiempo para «Deshacer» un borrado (RF-LIS-09 CA2). */
const UNDO_MS = 5000;

/**
 * Detalle de una lista (`/h/{id}/lists/{listId}`, apartado 6.2): elementos agrupados por pasillo,
 * marcar y desmarcar, captura rápida sobre el teclado, edición en una hoja y borrado con
 * «Deshacer». Lo de los elementos funciona igual sin conexión (va por la cola); lo de la lista
 * (editar, archivar, borrar, vaciar, desmarcar todo) exige conexión (RF-LIS-18 CA5).
 */
export default function ListDetailScreen() {
  const t = useTranslations();
  const router = useRouter();
  const householdId = useHouseholdId();
  const { listId } = useLocalSearchParams<{ listId: string }>();
  const household = useHousehold(householdId);
  const view = useListView(householdId, listId, household.data?.member.id ?? "");
  const back = () => (router.canGoBack() ? router.back() : router.replace(`/h/${householdId}/lists`));

  if (!view.snapshot || !household.data) {
    const notFound = typeof view.query.error === "object" && view.query.error !== null && (view.query.error as { status?: unknown }).status === 404;
    return (
      <Screen>
        <Stack.Screen options={{ title: t("lists.nav.index"), headerBackTitle: t("lists.detail.back") }} />
        {notFound ? (
          <Text variant="danger" testID="list-not-found">
            {t("lists.app.notFound")}
          </Text>
        ) : view.query.isError ? (
          <Text variant="danger">{errorMessage(t, view.query.error)}</Text>
        ) : (
          <Text variant="muted">{view.online ? t("common.loading") : t("lists.app.offlineNoData")}</Text>
        )}
        {notFound || view.query.isError ? <Button label={t("lists.app.back")} variant="secondary" onPress={back} /> : null}
      </Screen>
    );
  }
  return <ListDetail householdId={householdId} household={household.data} snapshot={view.snapshot} view={view} onGone={back} />;
}

interface DetailProps {
  householdId: string;
  household: HouseholdFacts & { member: { id: string; displayName: string } };
  snapshot: ListSnapshot;
  view: ReturnType<typeof useListView>;
  onGone: () => void;
}

function ListDetail({ householdId, household, snapshot, view, onGone }: DetailProps) {
  const t = useTranslations();
  const router = useRouter();
  const { colors, radii, spacing } = useTheme();
  const { list, items } = snapshot;
  const me = household.member.id;
  const caps = capabilitiesOf(list.type);
  const perm = listPermissions(household, list);
  const online = view.online;
  const writes = useItemWrites(householdId, list);
  const members = useMembers(householdId);
  const updateList = useUpdateList();
  const archive = useArchiveList();
  const restore = useRestoreList();
  const removeList = useDeleteList();
  const clearChecked = useClearChecked();
  const reset = useResetList();

  const [filter, setFilter] = useState<MineFilter>("all");
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editingList, setEditingList] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Borrado con «Deshacer»: el elemento se oculta y la escritura se encola a los 5 s (o al salir).
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [undo, setUndo] = useState<ListItem | null>(null);
  const pendingDelete = useRef<{ item: ListItem; timer: ReturnType<typeof setTimeout> } | null>(null);
  const fail = (error: unknown) => setFailure(errorMessage(t, error));

  function flushDelete(): void {
    const pending = pendingDelete.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingDelete.current = null;
    // Ya en la cola: el cambio optimista lo oculta; si el servidor responde 404 (lo borró otro), se descarta.
    writes
      .remove(pending.item)
      .catch(fail)
      .finally(() => setHidden((current) => new Set([...current].filter((id) => id !== pending.item.id))));
    setUndo((current) => (current?.id === pending.item.id ? null : current));
  }
  const flushRef = useRef(flushDelete);
  useEffect(() => {
    flushRef.current = flushDelete;
  });
  useEffect(() => () => flushRef.current(), []);

  function scheduleDelete(item: ListItem): void {
    flushDelete();
    setEditingItemId(null);
    setHidden((current) => new Set([...current, item.id]));
    setUndo(item);
    pendingDelete.current = { item, timer: setTimeout(() => flushRef.current(), UNDO_MS) };
  }

  function cancelDelete(): void {
    const pending = pendingDelete.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingDelete.current = null;
    setHidden((current) => new Set([...current].filter((id) => id !== pending.item.id)));
    setUndo(null);
  }

  const memberNames = useMemo(() => new Map((members.data?.items ?? []).map((member) => [member.id, member.displayName])), [members.data]);
  const memberName = (memberId: string | null) => (memberId === null ? null : memberId === me ? household.member.displayName : (memberNames.get(memberId) ?? null));
  const assignees = assignableMembers(members.data?.items ?? [], list).map((member) => ({ id: member.id, name: member.displayName }));
  const mine = showMineFilter(household.type, items);
  const { sections, visibleCount } = itemSections(items, { listType: list.type, memberId: me, filter: mine ? filter : "all", hidden });
  const checkedCount = items.filter((item) => item.isChecked).length;
  const editingItem = editingItemId ? (items.find((item) => item.id === editingItemId) ?? null) : null;

  const needsNet = online ? null : t("lists.app.needsConnection");
  const candidates: Array<SheetAction | null> = [
    perm.editList && perm.writable ? { key: "edit", label: t("lists.detail.rename"), disabledReason: needsNet, run: () => setEditingList(true) } : null,
    perm.remove && checkedCount > 0 && caps.cleanups.includes("clearChecked")
      ? { key: "clear", label: t("lists.detail.clearChecked"), disabledReason: needsNet, run: confirmClear }
      : null,
    perm.check && checkedCount > 0 && caps.cleanups.includes("reset") ? { key: "reset", label: t("lists.detail.reset"), disabledReason: needsNet, run: confirmReset } : null,
    perm.editList && list.archivedAt === null && capabilitiesOf(list.type).known
      ? { key: "archive", label: t("lists.detail.archive"), disabledReason: needsNet, run: () => archive.mutate({ householdId, listId: list.id }, { onError: fail }) }
      : null,
    perm.editList && list.archivedAt !== null
      ? { key: "restore", label: t("lists.detail.restore"), disabledReason: needsNet, run: () => restore.mutate({ householdId, listId: list.id }, { onError: fail }) }
      : null,
    perm.deleteList ? { key: "delete", label: t("lists.detail.delete"), danger: true, disabledReason: needsNet, run: confirmDelete } : null,
  ];
  const actions = candidates.filter((action): action is SheetAction => action !== null);

  function confirmClear(): void {
    Alert.alert(t("lists.detail.clearCheckedTitle"), t("lists.detail.clearCheckedBody", { count: checkedCount }), [
      { text: t("lists.form.cancel"), style: "cancel" },
      {
        text: t("lists.detail.clearChecked"),
        style: "destructive",
        onPress: () => clearChecked.mutate({ householdId, listId: list.id }, { onSuccess: (result) => setNotice(t("lists.detail.cleared", { count: result.cleared })), onError: fail }),
      },
    ]);
  }

  function confirmReset(): void {
    Alert.alert(t("lists.detail.resetTitle"), t("lists.detail.resetBody", { count: checkedCount }), [
      { text: t("lists.form.cancel"), style: "cancel" },
      { text: t("lists.detail.reset"), onPress: () => reset.mutate({ householdId, listId: list.id }, { onSuccess: (result) => setNotice(t("lists.detail.resetDone", { count: result.reset })), onError: fail }) },
    ]);
  }

  function confirmDelete(): void {
    Alert.alert(t("lists.detail.deleteTitle", { name: list.name }), t("lists.detail.deleteBody", { count: items.length }), [
      { text: t("lists.form.cancel"), style: "cancel" },
      { text: t("lists.detail.delete"), style: "destructive", onPress: () => removeList.mutate({ householdId, listId: list.id }, { onSuccess: onGone, onError: fail }) },
    ]);
  }

  const banner =
    !perm.writable && list.archivedAt !== null
      ? t("lists.detail.archivedBanner")
      : household.status !== "ACTIVE" && household.status !== "SETTLING"
        ? t("lists.detail.readOnlyBanner")
        : null;

  const header = (
    <View style={{ gap: spacing.md, padding: spacing.lg }}>
      <OfflineNotice online={online} updatedAt={view.updatedAt} />
      {banner ? (
        <Text testID="read-only-banner" style={{ padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border }}>
          {banner}
        </Text>
      ) : null}
      {view.waitingCount > 0 ? (
        <View
          style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border }}
          testID="list-waiting-writes"
        >
          <Icon name="CloudUpload" color={colors.textMuted} size={18} />
          <Text variant="muted" style={{ flex: 1 }}>
            {t("lists.app.waitingWrites", { count: view.waitingCount })}
          </Text>
        </View>
      ) : null}
      {view.failedCount > 0 ? (
        <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.danger }} testID="list-failed-writes">
          <Text variant="danger">{t("lists.app.failedWrites", { count: view.failedCount })}</Text>
          <Button label={t("lists.app.openPending")} variant="secondary" onPress={() => router.push("/pending")} />
        </View>
      ) : null}
      {list.description ? <Text variant="muted">{list.description}</Text> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, flexWrap: "wrap" }}>
        <Text variant="muted" testID="list-progress">
          {t("lists.detail.progress", { checked: checkedCount, total: items.length })}
        </Text>
        {list.visibility === "PRIVATE" ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs }} testID="private-badge">
            <Icon name="Lock" color={colors.textMuted} size={14} />
            <Text variant="muted">{t("lists.detail.privateBadge")}</Text>
          </View>
        ) : null}
      </View>
      {mine ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }} accessibilityLabel={t("lists.detail.filterMine")}>
          {(["all", "mine", "onlyMine"] as const).map((value) => (
            <Chip
              key={value}
              label={t(value === "all" ? "lists.detail.filterAll" : value === "mine" ? "lists.detail.filterMine" : "lists.detail.filterOnlyMine")}
              selected={filter === value}
              onPress={() => setFilter(value)}
            />
          ))}
        </View>
      ) : null}
      {failure ? (
        <Text variant="danger" accessibilityLiveRegion="polite">
          {failure}
        </Text>
      ) : null}
      {notice ? <Text variant="muted">{notice}</Text> : null}
      {items.length === 0 ? <Text variant="muted">{t(perm.add ? "lists.app.empty" : "lists.app.emptyReadOnly")}</Text> : null}
      {items.length > 0 && visibleCount === 0 ? <Text variant="muted">{t("lists.detail.emptyFiltered")}</Text> : null}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen
        options={{
          title: list.name,
          headerBackTitle: t("lists.detail.back"),
          headerRight: () =>
            actions.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("lists.app.menu")}
                onPress={() => setMenuOpen(true)}
                testID="list-menu"
                style={{ minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET, alignItems: "center", justifyContent: "center" }}
              >
                <Icon name="Ellipsis" color={colors.text} size={22} />
              </Pressable>
            ) : null,
        }}
      />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={Platform.OS === "ios" ? 100 : 0} style={{ flex: 1 }}>
        <SectionList
          sections={sections.map((section) => ({ ...section, data: section.items }))}
          keyExtractor={(item) => item.id}
          ListHeaderComponent={header}
          keyboardShouldPersistTaps="handled"
          contentInsetAdjustmentBehavior="automatic"
          stickySectionHeadersEnabled
          testID="list-items"
          renderSectionHeader={({ section }) =>
            section.titleKey ? (
              <Text variant="muted" accessibilityRole="header" style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.xs, backgroundColor: colors.background, fontWeight: "700" }}>
                {t(section.titleKey)}
              </Text>
            ) : null
          }
          ItemSeparatorComponent={() => <View style={{ height: 1, backgroundColor: colors.border, marginLeft: MIN_TOUCH_TARGET + spacing.sm }} />}
          renderItem={({ item }) => (
            <ItemRow
              item={item}
              pending={view.pendingItemIds.has(item.id)}
              canCheck={perm.check}
              canEdit={perm.edit}
              memberName={memberName}
              onToggle={() => {
                setFailure(null);
                writes.setChecked(item, !item.isChecked).catch(fail);
              }}
              onEdit={() => {
                setFailure(null);
                setEditingItemId(item.id);
              }}
            />
          )}
          contentContainerStyle={{ paddingBottom: spacing.xl }}
        />
        {undo ? (
          <View
            accessibilityLiveRegion="polite"
            testID="undo-toast"
            style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, marginHorizontal: spacing.md, marginBottom: spacing.sm, paddingHorizontal: spacing.lg, borderRadius: radii.md, backgroundColor: colors.text }}
          >
            <Text style={{ flex: 1, color: colors.background }} numberOfLines={1}>
              {t("lists.detail.itemDeleted", { name: undo.name })}
            </Text>
            <Pressable accessibilityRole="button" onPress={cancelDelete} style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }} testID="undo-delete">
              <Text style={{ color: colors.background, fontWeight: "700", textDecorationLine: "underline" }}>{t("lists.detail.undo")}</Text>
            </Pressable>
          </View>
        ) : null}
        {perm.add ? (
          <QuickAdd
            caps={caps}
            items={items}
            onAdd={(draft) => {
              setFailure(null);
              writes.add(draft).catch(fail);
            }}
          />
        ) : null}
      </KeyboardAvoidingView>

      <ItemSheet
        item={editingItem}
        caps={caps}
        assignees={assignees}
        canRemove={perm.remove}
        onClose={() => setEditingItemId(null)}
        onSave={(item, changes) => {
          setFailure(null);
          writes.update(item, changes).catch(fail);
        }}
        onDelete={scheduleDelete}
      />
      <ActionsSheet visible={menuOpen} title={list.name} actions={actions} onClose={() => setMenuOpen(false)} />
      <ListFormSheet
        visible={editingList}
        mode="edit"
        initial={{ name: list.name, type: "GENERIC", description: list.description ?? "", visibility: list.visibility === "PRIVATE" ? "PRIVATE" : list.visibility === "RESTRICTED" ? "RESTRICTED" : "HOUSEHOLD" }}
        showVisibility={perm.changeVisibility}
        pending={updateList.isPending}
        error={updateList.isError ? errorMessage(t, updateList.error) : null}
        onClose={() => {
          setEditingList(false);
          updateList.reset();
        }}
        onSubmit={(value) =>
          updateList.mutate(
            {
              householdId,
              listId: list.id,
              name: value.name,
              description: value.description.trim() || null,
              ...(value.visibility !== list.visibility ? { visibility: value.visibility, ...(list.visibility === "RESTRICTED" ? { sharedWithMemberIds: [] } : {}) } : {}),
            },
            {
              onSuccess: () => {
                setEditingList(false);
                setNotice(t("lists.form.saved"));
              },
            },
          )
        }
      />
    </View>
  );
}
