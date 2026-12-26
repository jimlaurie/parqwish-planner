"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { PackingType } from "@/lib/db";
import type { DayItemType } from "@shared/types/day-item";

// ==================== TYPES ====================


/** The Collection page's view: the category's own layout, the list, or photos only. */
export type CollectionViewMode = "tiles" | "table" | "gallery";
interface WishFilters {
  selectedTags: string[];
  showCompleted: boolean;
  searchQuery: string;
  sortBy: "priority" | "newest" | "title";
}

interface AppState {
  // Hydration flag — true once persisted state has been restored
  _hasHydrated: boolean;

  // Trip state (persisted to localStorage)
  currentTripId: string | null;
  setCurrentTripId: (id: string | null) => void;

  // Theme preference (persisted to localStorage)
  themePreference: "system" | "light" | "dark";
  setThemePreference: (pref: "system" | "light" | "dark") => void;

  // Temperature unit for weather (persisted); weather files are always °F
  temperatureUnit: "F" | "C";
  setTemperatureUnit: (unit: "F" | "C") => void;

  // Phase navigation
  activePhase: "plan" | "prepare" | "preview" | "play" | "publish" | null;
  setActivePhase: (phase: AppState["activePhase"]) => void;

  // Wish add modal
  showAddWishModal: boolean;
  setShowAddWishModal: (show: boolean) => void;

  // Wish editing
  editingWishId: string | null;
  setEditingWishId: (id: string | null) => void;

  // Wish filters
  wishFilters: WishFilters;
  toggleFilterTag: (tagId: string) => void;
  clearFilterTags: () => void;
  /** Filter to one tag alone, with any search cleared */
  showOnlyTag: (tagId: string) => void;
  setShowCompleted: (show: boolean) => void;
  setSearchQuery: (query: string) => void;
  setSortBy: (sort: WishFilters["sortBy"]) => void;
  resetFilters: () => void;

  // Wish catalog picker (Plan phase)
  showWishCatalogPicker: boolean;
  setShowWishCatalogPicker: (show: boolean) => void;

  // Prepare phase
  activePackingTabs: PackingType[];
  togglePackingTab: (tab: PackingType) => void;
  setActivePackingTabs: (tabs: PackingType[]) => void;
  showAddPackingModal: boolean;
  setShowAddPackingModal: (show: boolean) => void;
  editingPackingItemId: string | null;
  setEditingPackingItemId: (id: string | null) => void;
  packingShowCompleted: boolean;
  setPackingShowCompleted: (show: boolean) => void;
  showCatalogPicker: boolean;
  setShowCatalogPicker: (show: boolean) => void;

  // Photo exclusions for PDF (persisted) — keyed by tripId, value is set of excluded photo ids
  excludedPhotoIds: Record<string, string[]>;
  togglePhotoExclusion: (tripId: string, photoId: string) => void;

  // User identity (persisted to localStorage)
  currentUserId: string;
  setCurrentUserId: (id: string) => void;

  // User filter (not persisted — resets each session)
  activeUserFilter: string[] | null; // null = show all users
  setActiveUserFilter: (filter: string[] | null) => void;
  toggleUserFilter: (userId: string) => void;

  // Cloud sync opt-in (persisted) — false by default; user must explicitly enable
  cloudSyncEnabled: boolean;
  setCloudSyncEnabled: (enabled: boolean) => void;

  // Catalog page: gallery cards or list rows for Outfits/Equipment/Sundries/
  // Shopping (persisted — it's a viewing preference)
  catalogView: "gallery" | "list";
  setCatalogView: (view: "gallery" | "list") => void;

  // Collection page: each category's own layout ("tiles") or the sortable
  // table of every field ("table"); persisted like catalogView
  collectionView: CollectionViewMode;
  setCollectionView: (view: CollectionViewMode) => void;

  // Statuses ("closed", "seasonal") unticked in the park catalog lists
  // (CatalogStatusFilter.tsx: Plan's catalog panel and Preview's Add to
  // Day); one choice for every tab; empty = all shown
  hiddenCatalogStatuses: string[];
  setHiddenCatalogStatuses: (statuses: string[]) => void;
  // "Not available" ticked in the same lists: also shows what isn't there
  // on the days being planned (lib/item-availability.ts)
  showNotAvailable: boolean;
  setShowNotAvailable: (show: boolean) => void;

  // Partner branding (lib/partners.ts): set by a /with/<id> partner link,
  // persisted so the guest keeps seeing their partner; null = no partner
  partnerId: string | null;
  setPartnerId: (id: string | null) => void;
  // Session-only: the partner info popup (opened from the band or the sidebar card)
  partnerInfoOpen: boolean;
  setPartnerInfoOpen: (open: boolean) => void;

  // Session-only: true while sync's first download of this account's trips
  // is still running, so Home shows "Restoring your trips…" instead of the
  // first-visit Welcome screen on a device that just signed in.
  tripsRestoring: boolean;
  setTripsRestoring: (restoring: boolean) => void;

  // Session-only: true while sync's start-up run (download, push, trip
  // content) is going, at most RESTORE_TIMEOUT_MS. Home holds its artwork's
  // animations until it's done (the work shares the page's main thread, so
  // they jittered) and says "Syncing…".
  syncBusy: boolean;
  setSyncBusy: (busy: boolean) => void;

  // Play phase
  selectedPlayDate: string | null;
  setSelectedPlayDate: (date: string | null) => void;
  activeParkTab: string;
  setActiveParkTab: (tab: string) => void;
  highlightedLand: string | string[] | null;
  setHighlightedLand: (land: string | string[] | null) => void;
  hoveredTimelineItemId: string | null;
  setHoveredTimelineItemId: (id: string | null) => void;
  playItemPoolFilter: string;
  setPlayItemPoolFilter: (q: string) => void;
  editingTimelineItemId: string | null;
  setEditingTimelineItemId: (id: string | null) => void;

  // Timeline category filter (not persisted — resets each session) —
  // null = show every type; a non-empty array narrows what the Timeline
  // (and its map) display down to just those DayItem types.
  timelineTypeFilter: DayItemType[] | null;
  setTimelineTypeFilter: (types: DayItemType[] | null) => void;
  toggleTimelineType: (type: DayItemType, allTypes: DayItemType[]) => void;
}

// ==================== DEFAULT VALUES ====================

const DEFAULT_FILTERS: WishFilters = {
  selectedTags: [],
  showCompleted: true,
  searchQuery: "",
  sortBy: "priority",
};

// ==================== STORE ====================

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      // Hydration flag
      _hasHydrated: false,

      // Trip state
      currentTripId: null,
      setCurrentTripId: (id) => set({ currentTripId: id }),

      // Theme preference
      themePreference: "system",
      setThemePreference: (pref) => set({ themePreference: pref }),

      // Temperature unit
      temperatureUnit: "F",
      setTemperatureUnit: (unit) => set({ temperatureUnit: unit }),

      // Phase navigation
      activePhase: null,
      setActivePhase: (phase) => set({ activePhase: phase }),

      // Wish add modal
      showAddWishModal: false,
      setShowAddWishModal: (show) => set({ showAddWishModal: show }),

      // Wish editing
      editingWishId: null,
      setEditingWishId: (id) => set({ editingWishId: id }),

      // Wish filters
      wishFilters: { ...DEFAULT_FILTERS },

      toggleFilterTag: (tagId) =>
        set((state) => ({
          wishFilters: {
            ...state.wishFilters,
            selectedTags: state.wishFilters.selectedTags.includes(tagId)
              ? state.wishFilters.selectedTags.filter((t) => t !== tagId)
              : [...state.wishFilters.selectedTags, tagId],
          },
        })),

      clearFilterTags: () =>
        set((state) => ({
          wishFilters: { ...state.wishFilters, selectedTags: [] },
        })),

      showOnlyTag: (tagId) =>
        set((state) => ({
          wishFilters: { ...state.wishFilters, selectedTags: [tagId], searchQuery: "" },
        })),

      setShowCompleted: (show) =>
        set((state) => ({
          wishFilters: { ...state.wishFilters, showCompleted: show },
        })),

      setSearchQuery: (query) =>
        set((state) => ({
          wishFilters: { ...state.wishFilters, searchQuery: query },
        })),

      setSortBy: (sort) =>
        set((state) => ({
          wishFilters: { ...state.wishFilters, sortBy: sort },
        })),

      resetFilters: () =>
        set({ wishFilters: { ...DEFAULT_FILTERS } }),

      // Wish catalog picker (Plan phase)
      showWishCatalogPicker: false,
      setShowWishCatalogPicker: (show) => set({ showWishCatalogPicker: show }),

      // Prepare phase
      activePackingTabs: ["outfit"] as PackingType[],
      togglePackingTab: (tab) =>
        set((state) => {
          const current = state.activePackingTabs;
          if (current.includes(tab)) {
            // Don't allow deselecting the last tab
            if (current.length <= 1) return state;
            return { activePackingTabs: current.filter((t) => t !== tab) };
          }
          return { activePackingTabs: [...current, tab] };
        }),
      setActivePackingTabs: (tabs) => set({ activePackingTabs: tabs }),
      showAddPackingModal: false,
      setShowAddPackingModal: (show) => set({ showAddPackingModal: show }),
      editingPackingItemId: null,
      setEditingPackingItemId: (id) => set({ editingPackingItemId: id }),
      packingShowCompleted: true,
      setPackingShowCompleted: (show) => set({ packingShowCompleted: show }),
      showCatalogPicker: false,
      setShowCatalogPicker: (show) => set({ showCatalogPicker: show }),

      // Photo exclusions
      excludedPhotoIds: {},
      togglePhotoExclusion: (tripId, photoId) =>
        set((state) => {
          const current = state.excludedPhotoIds[tripId] ?? [];
          const next = current.includes(photoId)
            ? current.filter((id) => id !== photoId)
            : [...current, photoId];
          return { excludedPhotoIds: { ...state.excludedPhotoIds, [tripId]: next } };
        }),

      // User identity
      currentUserId: "user_primary",
      setCurrentUserId: (id) => set({ currentUserId: id }),

      // User filter
      activeUserFilter: null,
      setActiveUserFilter: (filter) => set({ activeUserFilter: filter }),
      toggleUserFilter: (userId) =>
        set((state) => {
          const current = state.activeUserFilter;
          if (!current) {
            // No filter active — start filtering to just this user
            return { activeUserFilter: [userId] };
          }
          if (current.includes(userId)) {
            const next = current.filter((id) => id !== userId);
            // If empty after removal, show all
            return { activeUserFilter: next.length > 0 ? next : null };
          }
          return { activeUserFilter: [...current, userId] };
        }),

      // Cloud sync — off by default; user opts in explicitly
      cloudSyncEnabled: false,
      setCloudSyncEnabled: (enabled) => set({ cloudSyncEnabled: enabled }),

      catalogView: "gallery",
      setCatalogView: (view) => set({ catalogView: view }),

      collectionView: "tiles",
      setCollectionView: (view) => set({ collectionView: view }),

      hiddenCatalogStatuses: [],
      setHiddenCatalogStatuses: (statuses) => set({ hiddenCatalogStatuses: statuses }),
      showNotAvailable: false,
      setShowNotAvailable: (show) => set({ showNotAvailable: show }),

      partnerId: null,
      setPartnerId: (id) => set({ partnerId: id }),
      partnerInfoOpen: false,
      setPartnerInfoOpen: (open) => set({ partnerInfoOpen: open }),

      tripsRestoring: false,
      setTripsRestoring: (restoring) => set({ tripsRestoring: restoring }),
      syncBusy: false,
      setSyncBusy: (busy) => set({ syncBusy: busy }),

      // Play phase
      selectedPlayDate: null,
      setSelectedPlayDate: (date) => set({ selectedPlayDate: date }),
      activeParkTab: "disneyland",
      setActiveParkTab: (tab) => set({ activeParkTab: tab }),
      highlightedLand: null,
      setHighlightedLand: (land) => set({ highlightedLand: land }),
      hoveredTimelineItemId: null,
      setHoveredTimelineItemId: (id) => set({ hoveredTimelineItemId: id }),
      playItemPoolFilter: "",
      setPlayItemPoolFilter: (q) => set({ playItemPoolFilter: q }),

      timelineTypeFilter: null,
      setTimelineTypeFilter: (types) => set({ timelineTypeFilter: types }),
      toggleTimelineType: (type, allTypes) => set((state) => {
        // null = every type showing. The first tap on a chip from that
        // state isolates just that type, matching how faceted filters
        // (Gmail labels, Trello) behave — not "remove this one from all".
        let next: DayItemType[];
        if (state.timelineTypeFilter === null) {
          next = [type];
        } else if (state.timelineTypeFilter.includes(type)) {
          next = state.timelineTypeFilter.filter((t) => t !== type);
        } else {
          next = [...state.timelineTypeFilter, type];
        }
        // Collapse back to "show all" rather than leaving an empty or
        // full-but-explicit set — both are equivalent to null and null is
        // the simpler state to reason about everywhere else.
        const collapsed = next.length === 0 || next.length === allTypes.length ? null : next;
        return { timelineTypeFilter: collapsed };
      }),
      editingTimelineItemId: null,
      setEditingTimelineItemId: (id) => set({ editingTimelineItemId: id }),
    }),
    {
      name: "parqwish-store",
      // Only persist trip selection — filters reset each session
      partialize: (state) => ({
        currentTripId: state.currentTripId,
        currentUserId: state.currentUserId,
        themePreference: state.themePreference,
        temperatureUnit: state.temperatureUnit,
        excludedPhotoIds: state.excludedPhotoIds,
        cloudSyncEnabled: state.cloudSyncEnabled,
        catalogView: state.catalogView,
        collectionView: state.collectionView,
        hiddenCatalogStatuses: state.hiddenCatalogStatuses,
        showNotAvailable: state.showNotAvailable,
        partnerId: state.partnerId,
      }),
    }
  )
);

// _hasHydrated tells pages the persisted selection (currentTripId etc.) has
// been read. localStorage is synchronous, so that read happens inside
// create() above, before `useAppStore` exists — an onRehydrateStorage
// callback that sets the flag through useAppStore throws there, persist
// swallows the error, and the flag stayed false forever. That silently
// disabled every page's "no trip selected → go Home" redirect, leaving
// them on "Loading trip..." for good. persist's own API works at any time.
// (persist isn't attached during the static build's server render, where
// there's no localStorage — hence the optional chaining.)
const markHydrated = () => useAppStore.setState({ _hasHydrated: true });
if (useAppStore.persist?.hasHydrated()) markHydrated();
else useAppStore.persist?.onFinishHydration(markHydrated);
