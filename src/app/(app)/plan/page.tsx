"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence } from "framer-motion";
import { useAppStore } from "@/lib/store";
import { useTrips } from "@/hooks/use-trips";
import { useTripWishes } from "@/hooks/use-trip-wishes";
import { useUsers } from "@/hooks/use-users";
import { useTwoColumns, twoColumnClasses } from "@/hooks/use-two-columns";
import { useTripWeather } from "@/hooks/use-trip-weather";
import { datesBetween } from "@/lib/dates";
import { WISH_TAGS } from "@/lib/constants";
import SidebarLayout from "@/components/SidebarLayout";
import PlanHeader from "@/components/PlanHeader";
import WeatherStrip from "@/components/weather/WeatherStrip";
import WishCard from "@/components/WishCard";
import WishFormModal from "@/components/WishFormModal";
import WishCatalogPickerModal from "@/components/WishCatalogPickerModal";
import CatalogBrowser from "@/components/CatalogBrowser";
import EmptyState from "@/components/EmptyState";
import UserPanel from "@/components/UserPanel";
import { auth } from "@/lib/auth";
import { resolveOwnerBadge } from "@/lib/owner-badge";
import { showUndoToast } from "@/lib/undo-toast";
import { useItemNotice } from "@/hooks/use-item-availability";
import { tripDays } from "@/lib/trip-days";
import { tripResortIds } from "@/lib/trip-resorts";

const ACCENT = "var(--color-accent-plan)";

export default function PlanPage() {
  const router = useRouter();
  const {
    _hasHydrated,
    currentTripId,
    showAddWishModal,
    setShowAddWishModal,
    editingWishId,
    setEditingWishId,
    showWishCatalogPicker,
    setShowWishCatalogPicker,
    wishFilters,
    toggleFilterTag,
    clearFilterTags,
    setShowCompleted,
    setSearchQuery,
  } = useAppStore();
  const { currentTrip } = useTrips();
  const { userMap, users } = useUsers();
  // Badges matter for a solo-family account collaborating with others too,
  // not just accounts with multiple local Trip Users — see owner-badge.ts.
  const showUserBadges = users.length > 1 || Object.keys(currentTrip?.members ?? {}).length > 1;
  const weather = useTripWeather(datesBetween(currentTrip?.startDate ?? "", currentTrip?.endDate ?? ""));
  const myUid = auth.currentUser?.uid;
  // What each wish's park item's dates mean for the trip: it stays, with a warning if it's closed for some of it
  const days = useMemo(() => tripDays(currentTrip), [currentTrip]);
  const getNotice = useItemNotice(days, tripResortIds(currentTrip));
  // Room for two equal columns (use-two-columns.ts): the trip's plan on the
  // left and the park catalog pinned open on the right. Otherwise the
  // catalog is a collapsible block above the list.
  const [contentRef, isWide] = useTwoColumns();
  const {
    wishes,
    stats,
    addWish,
    updateWish,
    toggleCompleted,
    unselectWish,
    restoreWishSelection,
    deleteWishForever,
    selectExistingWish,
    getWishById,
    loading,
  } = useTripWishes();

  // Multi-group add popover state
  const [showGroupPicker, setShowGroupPicker] = useState(false);

  // Redirect to home if no trip selected — delayed to avoid racing IndexedDB
  useEffect(() => {
    if (!_hasHydrated || currentTripId) return;
    const timer = setTimeout(() => {
      if (!useAppStore.getState().currentTripId) {
        router.push("/");
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [_hasHydrated, currentTripId, router]);

  const handleAddNew = useCallback(() => {
    const activeFilters = wishFilters.selectedTags;
    if (activeFilters.length > 1) {
      setShowGroupPicker(true);
    } else {
      setShowAddWishModal(true);
    }
  }, [wishFilters.selectedTags, setShowAddWishModal]);

  const handleGroupSelected = useCallback(
    (_tagId: string) => {
      setShowGroupPicker(false);
      // Pre-select the tag so the form opens with it
      setShowAddWishModal(true);
    },
    [setShowAddWishModal]
  );

  if (!currentTripId || !currentTrip) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3">
        <div className="w-8 h-8 border-2 border-[var(--color-gold)] border-t-transparent rounded-full animate-spin" />
        <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>Loading trip...</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3">
        <div className="w-8 h-8 border-2 border-[var(--color-gold)] border-t-transparent rounded-full animate-spin" />
        <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>Loading wishes...</p>
      </div>
    );
  }

  // ==================== SIDEBAR ====================

  const sidebar = (
    <div className="flex flex-col h-full py-4">
      <h2
        className="px-4 text-lg font-bold mb-2"
        style={{ color: "var(--color-heading)" }}
      >
        Pick
      </h2>
      <p
        className="px-4 text-xs mb-4"
        style={{ color: "var(--color-text-dim)" }}
      >
        Filter wishes by type
      </p>

      {/* Search */}
      <div className="px-3 mb-3">
        <input
          type="text"
          value={wishFilters.searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search wishes..."
          aria-label="Search wishes"
          className="w-full px-3 py-2 rounded-lg text-xs outline-none
                     border border-white/10 focus:border-white/25
                     transition-colors duration-200"
          style={{
            backgroundColor: "var(--color-bg-card)",
            color: "var(--color-text-primary)",
          }}
        />
      </div>

      {/* Tag filters */}
      <nav className="flex flex-col gap-0.5 px-2">
        {WISH_TAGS.map((tag) => {
          const isActive = wishFilters.selectedTags.includes(tag.id);
          const count = stats.byTag[tag.id] ?? 0;

          return (
            <button
              key={tag.id}
              onClick={() => toggleFilterTag(tag.id)}
              aria-pressed={isActive}
              className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium
                         transition-all duration-200 cursor-pointer text-left"
              style={{
                color: isActive ? ACCENT : "var(--color-text-muted)",
                backgroundColor: isActive ? `color-mix(in srgb, ${ACCENT} 8%, transparent)` : "transparent",
                borderLeft: isActive ? `3px solid ${ACCENT}` : "3px solid transparent",
              }}
            >
              <span aria-hidden="true">{tag.icon}</span>
              <span className="flex-1">{tag.label}</span>
              {count > 0 && (
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded-full font-bold"
                  style={{
                    backgroundColor: isActive ? `color-mix(in srgb, ${ACCENT} 12%, transparent)` : "var(--color-surface-raised)",
                    color: isActive ? ACCENT : "var(--color-text-dim)",
                  }}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Filter controls */}
      <div className="px-4 mt-4 flex flex-col gap-2">
        {wishFilters.selectedTags.length > 0 && (
          <button
            onClick={clearFilterTags}
            className="text-xs cursor-pointer transition-colors hover:opacity-80"
            style={{ color: "var(--color-text-muted)" }}
          >
            Clear filters
          </button>
        )}
        <button
          onClick={() => setShowCompleted(!wishFilters.showCompleted)}
          className="text-xs cursor-pointer transition-colors hover:opacity-80"
          style={{ color: "var(--color-text-muted)" }}
        >
          {wishFilters.showCompleted ? "\u2705 Hide completed" : "\u25FB Show completed"}
        </button>
      </div>

      {/* Group/Family filter */}
      <UserPanel />
    </div>
  );

  // ==================== RENDER ====================

  return (
    <SidebarLayout sidebar={sidebar} sidebarWidth={220}>
      <div ref={contentRef} className="px-6 py-8 max-w-6xl">
        {/* Header */}
        <PlanHeader trip={currentTrip} stats={stats} />
        <WeatherStrip weather={weather} accent="var(--color-accent-plan)" />

        <div className={twoColumnClasses(isWide)}>
          {/* ==================== LEFT: THE TRIP'S PLAN ==================== */}
          <div className="min-w-0">
            {/* Narrow screens: catalog sits above the list */}
            {!isWide && <CatalogBrowser />}

            {/* Toolbar — the two ways to add something that isn't in the park catalog */}
            <div className="flex flex-wrap items-center gap-2 mb-3 relative">
              <h2 className="text-sm font-semibold flex-1 whitespace-nowrap" style={{ color: "var(--color-text-secondary)" }}>
                Your wishes for this trip
              </h2>
              <button
                onClick={() => setShowWishCatalogPicker(true)}
                className="px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap cursor-pointer
                           transition-all duration-150 hover:brightness-110"
                style={{
                  color: ACCENT,
                  border: `1px solid color-mix(in srgb, ${ACCENT} 50%, transparent)`,
                }}
                title="Reuse a wish you saved on an earlier trip"
              >
                My saved wishes
              </button>
              <button
                onClick={handleAddNew}
                className="px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap cursor-pointer
                           transition-all duration-150 hover:brightness-110"
                style={{ backgroundColor: ACCENT, color: "var(--color-bg-deep)" }}
              >
                + Custom wish
              </button>

              {/* Group picker popover */}
              {showGroupPicker && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setShowGroupPicker(false)}
                  />
                  <div
                    className="absolute top-full right-0 mt-2 z-50 rounded-xl shadow-lg p-2 min-w-[160px]"
                    style={{
                      backgroundColor: "var(--color-bg-card)",
                      border: "1px solid var(--color-border-subtle)",
                    }}
                  >
                    <p
                      className="text-xs px-2 py-1 mb-1"
                      style={{ color: "var(--color-text-dim)" }}
                    >
                      Add to which group?
                    </p>
                    {wishFilters.selectedTags.map((tagId) => {
                      const tag = WISH_TAGS.find((t) => t.id === tagId);
                      if (!tag) return null;
                      return (
                        <button
                          key={tagId}
                          onClick={() => handleGroupSelected(tagId)}
                          className="flex items-center gap-2 w-full px-3 py-2 rounded-lg text-sm
                                     cursor-pointer hover:bg-white/5 transition-colors text-left"
                          style={{ color: "var(--color-text-primary)" }}
                        >
                          <span aria-hidden="true">{tag.icon}</span>
                          <span>{tag.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            {/* Wish List */}
            {!loading && wishes.length === 0 && stats.total === 0 && (
              <EmptyState
                icon={"\u2B50"}
                title="No wishes yet"
                description={`Pick rides, shows, and dining from the park catalog ${isWide ? "on the right" : "above"}, or add a custom wish for anything else you want to do.`}
              />
            )}

            {!loading && wishes.length === 0 && stats.total > 0 && (
              <EmptyState
                icon={"\u{1F50D}"}
                title="No matches"
                description="No wishes match your current filters. Try adjusting your search or tag selection."
              />
            )}

            {wishes.length > 0 && (
              <div className="flex flex-col gap-2">
                <AnimatePresence mode="popLayout">
                  {wishes.map((wish) => {
                    // A wish can be shared by several people on the trip — one badge each.
                    const badges = showUserBadges
                      ? wish.owners
                          .map((o) => resolveOwnerBadge(o, { userMap, members: currentTrip?.members, myUid }))
                          .filter((b): b is NonNullable<typeof b> => !!b)
                      : [];
                    return (
                      <WishCard
                        key={wish.id}
                        wish={wish}
                        onToggleCompleted={toggleCompleted}
                        onEdit={setEditingWishId}
                        userBadges={badges}
                        notice={getNotice(wish)}
                      />
                    );
                  })}
                </AnimatePresence>

                <p
                  className="text-xs text-center mt-3"
                  style={{ color: "var(--color-text-dim)" }}
                >
                  Tap any wish to edit
                </p>
              </div>
            )}
          </div>

          {/* ==================== RIGHT: PARK CATALOG (wide screens) ==================== */}
          {isWide && (
            <aside data-testid="catalog-panel" className="sticky top-[4.5rem] h-[calc(100vh-6rem)]">
              <CatalogBrowser variant="panel" />
            </aside>
          )}
        </div>
      </div>

      {/* Add Wish Modal */}
      <WishFormModal
        visible={showAddWishModal}
        plannedDays={days}
        onClose={() => setShowAddWishModal(false)}
        onSave={async (data) => {
          await addWish(data);
          setShowAddWishModal(false);
        }}
      />

      {/* Edit Wish Modal */}
      <WishFormModal
        visible={!!editingWishId}
        wishId={editingWishId ?? undefined}
        getWishById={getWishById}
        onClose={() => setEditingWishId(null)}
        onSave={async (data) => {
          if (editingWishId) {
            await updateWish(editingWishId, data);
            setEditingWishId(null);
          }
        }}
        onUnselectFromTrip={async () => {
          if (!editingWishId) return;
          const wish = await getWishById(editingWishId);
          const removed = await unselectWish(editingWishId);
          setEditingWishId(null);
          if (removed) {
            showUndoToast(
              `Removed “${wish?.title ?? "wish"}” from this trip`,
              () => restoreWishSelection(removed),
            );
          }
        }}
        onDeleteForever={async () => {
          if (editingWishId) {
            await deleteWishForever(editingWishId);
            setEditingWishId(null);
          }
        }}
      />

      {/* Wish Catalog Picker Modal */}
      <WishCatalogPickerModal
        visible={showWishCatalogPicker}
        onClose={() => setShowWishCatalogPicker(false)}
        onSelectWish={selectExistingWish}
      />
    </SidebarLayout>
  );
}
