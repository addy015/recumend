import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
} from "react";
import {
  Bookmark,
  Edit3,
  Trash2,
  ArrowBigUp,
  ExternalLink,
  Plus,
  AlertCircle,
  Heart,
  Lock,
  Globe,
  Loader2,
  Search,
  Share2,
  MoreVertical,
  GripVertical,
  ChevronsUp,
  ChevronsDown,
  Check,
  Download,
  Sparkles,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useItems } from "../context/ItemContext";
import { CATEGORIES, getCategoryBadgeClass } from "../constants/categories";
import {
  getSafeExternalLink,
  getAvatarUrl,
  openSafeExternalLink,
} from "../lib/avatar";
import { registerBackHandler } from "../lib/backButtonHandler";
import CategoryFilter from "./CategoryFilter";
import EditRecommendationModal from "./EditRecommendationModal";
import ExportRecsModal from "./ExportRecsModal";
import ExpandableNote from "./ExpandableNote";

// User dashboard for managing personal created recommendations, private vault items, and endorsements
export default function MyRecommendations({
  onOpenAddModal,
  searchQuery = "",
  onOpenShare,
  onSelectUser,
  onAskRika,
  onToast,
}) {
  const { user, profile } = useAuth();
  const {
    myItems,
    myPrivateItems = [],
    upvotedItems = [],
    deleteItem,
    toggleRecommend,
    toggleItemPrivacy,
    vaultError,
    refreshPrivateItems,
    toggleWatched,
    isWatched,
    watchOrders = { created: [], upvoted: [], private: [] },
    saveOrder,
  } = useItems();

  // Active sub-tab ('created' | 'upvoted' | 'private')
  const [activeTab, setActiveTab] = useState("private");
  const [createdCategory, setCreatedCategory] = useState("all");
  const [upvotedCategory, setUpvotedCategory] = useState("all");
  const [vaultCategory, setVaultCategory] = useState("all");

  // Optional filter for watched status ('all' | 'unwatched' | 'watched')
  const [watchedFilter, setWatchedFilter] = useState("all");

  // Export recommendations modal
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);

  // Drag and drop state
  const [draggedItemId, setDraggedItemId] = useState(null);
  const [dragOverItemId, setDragOverItemId] = useState(null);

  // Touch device detection to isolate mobile app from OS-level drag gestures (Origin Island / floating windows)
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  useEffect(() => {
    if (typeof window !== "undefined") {
      setIsTouchDevice(
        "ontouchstart" in window ||
          navigator.maxTouchPoints > 0 ||
          window.matchMedia("(pointer: coarse)").matches,
      );
    }
  }, []);

  const touchStateRef = useRef({
    active: false,
    tabKey: null,
    draggedId: null,
    overId: null,
  });

  const [editingItem, setEditingItem] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [deleteConfirmItem, setDeleteConfirmItem] = useState(null);
  const [privacyModalItem, setPrivacyModalItem] = useState(null);
  const [isTogglingPrivacy, setIsTogglingPrivacy] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);
  const [activeMenuId, setActiveMenuId] = useState(null);
  const backdropMouseDownRef = useRef(false);

  // Sorter: Newly added items (not yet in saved watch order) ALWAYS land at the very top (sorted newest first),
  // followed by custom watch order items (persisting user's drag / move positions).
  const sortWithWatchOrder = useCallback(
    (itemsList, tabKey) => {
      const order = watchOrders[tabKey] || [];
      if (!order.length) {
        return [...itemsList].sort((a, b) => {
          const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
          const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
          if (dateB !== dateA) return dateB - dateA;
          return String(a.id || "").localeCompare(String(b.id || ""));
        });
      }

      const orderMap = new Map(order.map((id, index) => [id, index]));

      return [...itemsList].sort((a, b) => {
        const hasA = orderMap.has(a.id);
        const hasB = orderMap.has(b.id);

        // New items (not yet in saved watch order) ALWAYS take precedence at the top
        if (!hasA && hasB) return -1;
        if (hasA && !hasB) return 1;

        // If both are new items, sort newest first
        if (!hasA && !hasB) {
          const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
          const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
          if (dateB !== dateA) return dateB - dateA;
          return String(a.id || "").localeCompare(String(b.id || ""));
        }

        // If both are in saved watch order, sort by user's assigned position
        const posA = orderMap.get(a.id);
        const posB = orderMap.get(b.id);
        if (posA !== posB) return posA - posB;

        // Stable fallback
        const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
        const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
        if (dateB !== dateA) return dateB - dateA;
        return String(a.id || "").localeCompare(String(b.id || ""));
      });
    },
    [watchOrders],
  );

  // Helper to get currently visible effective list for a sub-tab in exact display order
  const getEffectiveList = useCallback(
    (tabKey) => {
      const baseItems =
        tabKey === "created"
          ? myItems
          : tabKey === "upvoted"
            ? upvotedItems
            : myPrivateItems;
      return sortWithWatchOrder(baseItems, tabKey);
    },
    [myItems, upvotedItems, myPrivateItems, sortWithWatchOrder],
  );

  // Move item to top
  const handleMoveToTop = (tabKey, itemId) => {
    const effectiveIds = getEffectiveList(tabKey).map((it) => it.id);
    const filtered = effectiveIds.filter((id) => id !== itemId);
    const nextOrder = [itemId, ...filtered];
    saveOrder(tabKey, nextOrder);
    onToast?.({ message: "Moved to top of your watch order" });
  };

  // Move item to bottom
  const handleMoveToBottom = (tabKey, itemId) => {
    const effectiveIds = getEffectiveList(tabKey).map((it) => it.id);
    const filtered = effectiveIds.filter((id) => id !== itemId);
    const nextOrder = [...filtered, itemId];
    saveOrder(tabKey, nextOrder);
    onToast?.({ message: "Moved to bottom of your watch order" });
  };

  // Auto-scroll buffer state for smooth drag-and-drop
  const scrollAnimRef = useRef(null);
  const scrollSpeedRef = useRef(0);

  const stopAutoScroll = useCallback(() => {
    scrollSpeedRef.current = 0;
    if (scrollAnimRef.current) {
      cancelAnimationFrame(scrollAnimRef.current);
      scrollAnimRef.current = null;
    }
  }, []);

  const startAutoScrollLoop = useCallback(() => {
    if (scrollAnimRef.current) return;
    const loop = () => {
      if (scrollSpeedRef.current !== 0) {
        window.scrollBy(0, scrollSpeedRef.current);
        scrollAnimRef.current = requestAnimationFrame(loop);
      } else {
        scrollAnimRef.current = null;
      }
    };
    scrollAnimRef.current = requestAnimationFrame(loop);
  }, []);

  const handleAutoScroll = useCallback(
    (clientY) => {
      if (typeof window === "undefined" || clientY == null) return;
      const viewportHeight = window.innerHeight;
      const THRESHOLD = 150; // 150px buffer zone from top and bottom
      const MAX_SPEED = 22; // Maximum scroll speed per frame

      if (clientY < THRESHOLD) {
        // Upper zone: scroll smoothly up
        const distance = Math.max(0, clientY);
        const intensity = (THRESHOLD - distance) / THRESHOLD;
        scrollSpeedRef.current = -Math.max(4, Math.ceil(intensity * MAX_SPEED));
        startAutoScrollLoop();
      } else if (clientY > viewportHeight - THRESHOLD) {
        // Lower zone: scroll smoothly down
        const distance = Math.max(0, viewportHeight - clientY);
        const intensity = (THRESHOLD - distance) / THRESHOLD;
        scrollSpeedRef.current = Math.max(4, Math.ceil(intensity * MAX_SPEED));
        startAutoScrollLoop();
      } else {
        // Dead zone in middle: stop scrolling
        stopAutoScroll();
      }
    },
    [startAutoScrollLoop, stopAutoScroll],
  );

  // Global window listener while dragging an item
  useEffect(() => {
    if (!draggedItemId) {
      stopAutoScroll();
      return;
    }

    const onWindowDragOver = (e) => {
      if (e.clientY != null) {
        handleAutoScroll(e.clientY);
      }
    };

    const onDragStop = () => {
      stopAutoScroll();
    };

    window.addEventListener("dragover", onWindowDragOver, { passive: true });
    window.addEventListener("dragend", onDragStop);
    window.addEventListener("drop", onDragStop);

    return () => {
      window.removeEventListener("dragover", onWindowDragOver);
      window.removeEventListener("dragend", onDragStop);
      window.removeEventListener("drop", onDragStop);
      stopAutoScroll();
    };
  }, [draggedItemId, handleAutoScroll, stopAutoScroll]);

  // Drag handlers
  const handleDragStart = (e, itemId) => {
    setDraggedItemId(itemId);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragOver = (e, itemId) => {
    e.preventDefault();
    if (dragOverItemId !== itemId) {
      setDragOverItemId(itemId);
    }
    handleAutoScroll(e.clientY);
  };

  const handleDrop = (e, tabKey, targetItemId) => {
    e.preventDefault();
    stopAutoScroll();
    if (!draggedItemId || draggedItemId === targetItemId) {
      setDraggedItemId(null);
      setDragOverItemId(null);
      return;
    }

    const effectiveIds = getEffectiveList(tabKey).map((it) => it.id);
    const sourceIdx = effectiveIds.indexOf(draggedItemId);
    const targetIdx = effectiveIds.indexOf(targetItemId);

    if (sourceIdx !== -1 && targetIdx !== -1) {
      effectiveIds.splice(sourceIdx, 1);
      effectiveIds.splice(targetIdx, 0, draggedItemId);
      saveOrder(tabKey, effectiveIds);
    }

    setDraggedItemId(null);
    setDragOverItemId(null);
  };

  const handleDragEnd = () => {
    stopAutoScroll();
    setDraggedItemId(null);
    setDragOverItemId(null);
  };

  // Touch Drag-and-Drop handlers for Mobile / Capacitor App:
  // Runs purely within DOM / JavaScript touch events, keeping the gesture isolated from Android's
  // View.startDragAndDrop system API to prevent Origin Island / Floating Mini-Window tray collisions.
  const handleTouchDragStart = (e, itemId, tabKey) => {
    if (searchQuery?.trim()) return;
    touchStateRef.current = {
      active: true,
      tabKey,
      draggedId: itemId,
      overId: itemId,
    };
    setDraggedItemId(itemId);
    setDragOverItemId(itemId);
  };

  useEffect(() => {
    const onWindowTouchMove = (e) => {
      if (!touchStateRef.current.active) return;
      const touch = e.touches[0];
      if (!touch) return;

      // Prevent native viewport scrolling while intentionally reordering via handle
      if (e.cancelable) {
        e.preventDefault();
      }

      // Safe clamp: keeps coordinates at least 75px away from status bar / camera notch / dynamic island
      const safeY = Math.max(
        75,
        Math.min(window.innerHeight - 75, touch.clientY),
      );
      handleAutoScroll(safeY);

      // Hit-test target card
      const el = document.elementFromPoint(touch.clientX, safeY);
      const cardEl = el?.closest?.("[data-rec-id]");
      if (cardEl) {
        const targetId = cardEl.getAttribute("data-rec-id");
        if (targetId && targetId !== touchStateRef.current.overId) {
          touchStateRef.current.overId = targetId;
          setDragOverItemId(targetId);
        }
      }
    };

    const onWindowTouchEnd = () => {
      if (!touchStateRef.current.active) return;
      stopAutoScroll();

      const { tabKey, draggedId, overId } = touchStateRef.current;
      if (tabKey && draggedId && overId && draggedId !== overId) {
        const effectiveIds = getEffectiveList(tabKey).map((it) => it.id);
        const sourceIdx = effectiveIds.indexOf(draggedId);
        const targetIdx = effectiveIds.indexOf(overId);

        if (sourceIdx !== -1 && targetIdx !== -1) {
          effectiveIds.splice(sourceIdx, 1);
          effectiveIds.splice(targetIdx, 0, draggedId);
          saveOrder(tabKey, effectiveIds);
          onToast?.({ message: "Watch order updated" });
        }
      }

      touchStateRef.current = {
        active: false,
        tabKey: null,
        draggedId: null,
        overId: null,
      };
      setDraggedItemId(null);
      setDragOverItemId(null);
    };

    const onWindowTouchCancel = () => {
      if (!touchStateRef.current.active) return;
      stopAutoScroll();
      touchStateRef.current = {
        active: false,
        tabKey: null,
        draggedId: null,
        overId: null,
      };
      setDraggedItemId(null);
      setDragOverItemId(null);
    };

    window.addEventListener("touchmove", onWindowTouchMove, { passive: false });
    window.addEventListener("touchend", onWindowTouchEnd);
    window.addEventListener("touchcancel", onWindowTouchCancel);

    return () => {
      window.removeEventListener("touchmove", onWindowTouchMove);
      window.removeEventListener("touchend", onWindowTouchEnd);
      window.removeEventListener("touchcancel", onWindowTouchCancel);
    };
  }, [handleAutoScroll, stopAutoScroll, getEffectiveList, saveOrder, onToast]);

  // Lock background scroll while any local modal is open
  useEffect(() => {
    const hasModal = Boolean(
      editingItem || deleteConfirmItem || privacyModalItem || isExportModalOpen,
    );
    if (!hasModal || typeof document === "undefined") return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [editingItem, deleteConfirmItem, privacyModalItem, isExportModalOpen]);

  // Register open local modals/menus with Android hardware back-button stack (LIFO)
  useEffect(() => {
    if (editingItem) return registerBackHandler(() => setEditingItem(null));
  }, [editingItem]);

  useEffect(() => {
    if (deleteConfirmItem) {
      return registerBackHandler(() => {
        if (!deletingId) setDeleteConfirmItem(null);
      });
    }
  }, [deleteConfirmItem, deletingId]);

  useEffect(() => {
    if (privacyModalItem) {
      return registerBackHandler(() => {
        if (!isTogglingPrivacy) setPrivacyModalItem(null);
      });
    }
  }, [privacyModalItem, isTogglingPrivacy]);

  useEffect(() => {
    if (activeMenuId) return registerBackHandler(() => setActiveMenuId(null));
  }, [activeMenuId]);

  // Close modals on Escape key
  useEffect(() => {
    if (!privacyModalItem && !deleteConfirmItem) return;
    function handleKeyDown(e) {
      if (e.key === "Escape") {
        if (!isTogglingPrivacy) setPrivacyModalItem(null);
        if (!deletingId) setDeleteConfirmItem(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [privacyModalItem, deleteConfirmItem, isTogglingPrivacy, deletingId]);

  // Close 3-dots card menu on click outside or Escape
  useEffect(() => {
    if (!activeMenuId) return;
    function handleClickOutside(e) {
      if (!e.target.closest("[data-card-menu]")) {
        setActiveMenuId(null);
      }
    }
    function handleKeyDown(e) {
      if (e.key === "Escape") setActiveMenuId(null);
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [activeMenuId]);

  // Auto-fetch private items if vault is empty on tab switch (avoids needing full page reload)
  useEffect(() => {
    if (activeTab === "private" && myPrivateItems.length === 0) {
      refreshPrivateItems?.();
    }
  }, [activeTab, myPrivateItems.length, refreshPrivateItems]);

  // Filter created public items by category, search query, and watched filter
  const filteredCreatedItems = useMemo(() => {
    let result = [...myItems];

    if (createdCategory !== "all") {
      result = result.filter((item) => item.category === createdCategory);
    }

    if (watchedFilter === "watched") {
      result = result.filter((item) => isWatched(item.id));
    } else if (watchedFilter === "unwatched") {
      result = result.filter((item) => !isWatched(item.id));
    }

    if (searchQuery && typeof searchQuery === "string" && searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      result = result.filter((item) => {
        const matchTitle = (item.title || "").toLowerCase().includes(q);
        const matchCategory = (item.category || "").toLowerCase().includes(q);
        const matchCustomCat = (item.metadata?.custom_category || "")
          .toLowerCase()
          .includes(q);
        const matchNote = (item.metadata?.note || "").toLowerCase().includes(q);
        const matchAuthor = (item.metadata?.author || "")
          .toLowerCase()
          .includes(q);
        const matchPlatform = (item.metadata?.platform || "")
          .toLowerCase()
          .includes(q);
        return (
          matchTitle ||
          matchCategory ||
          matchCustomCat ||
          matchNote ||
          matchAuthor ||
          matchPlatform
        );
      });
    }

    return sortWithWatchOrder(result, "created");
  }, [
    myItems,
    createdCategory,
    watchedFilter,
    isWatched,
    searchQuery,
    sortWithWatchOrder,
  ]);

  // Filter upvoted items by category, search query, and watched filter
  const filteredUpvotedItems = useMemo(() => {
    let result = [...upvotedItems];

    if (upvotedCategory !== "all") {
      result = result.filter((item) => item.category === upvotedCategory);
    }

    if (watchedFilter === "watched") {
      result = result.filter((item) => isWatched(item.id));
    } else if (watchedFilter === "unwatched") {
      result = result.filter((item) => !isWatched(item.id));
    }

    if (searchQuery && typeof searchQuery === "string" && searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      result = result.filter((item) => {
        const matchTitle = (item.title || "").toLowerCase().includes(q);
        const matchCategory = (item.category || "").toLowerCase().includes(q);
        const matchCustomCat = (item.metadata?.custom_category || "")
          .toLowerCase()
          .includes(q);
        const matchNote = (item.metadata?.note || "").toLowerCase().includes(q);
        const matchAuthor = (item.metadata?.author || "")
          .toLowerCase()
          .includes(q);
        const matchPlatform = (item.metadata?.platform || "")
          .toLowerCase()
          .includes(q);
        const matchCreator =
          (item.creator?.username || "").toLowerCase().includes(q) ||
          (item.creator?.display_name || "").toLowerCase().includes(q);
        return (
          matchTitle ||
          matchCategory ||
          matchCustomCat ||
          matchNote ||
          matchAuthor ||
          matchPlatform ||
          matchCreator
        );
      });
    }

    return sortWithWatchOrder(result, "upvoted");
  }, [
    upvotedItems,
    upvotedCategory,
    watchedFilter,
    isWatched,
    searchQuery,
    sortWithWatchOrder,
  ]);

  // Filter private vault items by category, search query, and watched filter
  const filteredPrivateItems = useMemo(() => {
    let result = [...myPrivateItems];

    if (vaultCategory !== "all") {
      result = result.filter((item) => item.category === vaultCategory);
    }

    if (watchedFilter === "watched") {
      result = result.filter((item) => isWatched(item.id));
    } else if (watchedFilter === "unwatched") {
      result = result.filter((item) => !isWatched(item.id));
    }

    if (searchQuery && typeof searchQuery === "string" && searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      result = result.filter((item) => {
        const title = (item.title || "").toLowerCase();
        const category = (item.category || "").toLowerCase();
        const customCat = (item.metadata?.custom_category || "").toLowerCase();
        const note = (item.metadata?.note || "").toLowerCase();
        const author = (item.metadata?.author || "").toLowerCase();
        const platform = (item.metadata?.platform || "").toLowerCase();

        return (
          title.includes(q) ||
          category.includes(q) ||
          customCat.includes(q) ||
          note.includes(q) ||
          author.includes(q) ||
          platform.includes(q)
        );
      });
    }

    return sortWithWatchOrder(result, "private");
  }, [
    myPrivateItems,
    vaultCategory,
    watchedFilter,
    isWatched,
    searchQuery,
    sortWithWatchOrder,
  ]);

  // Permanently delete a recommendation created by this user
  const handleDelete = async (itemId) => {
    setDeletingId(itemId);
    setErrorMessage(null);
    const res = await deleteItem(itemId);
    setDeletingId(null);
    setDeleteConfirmItem(null);
    if (res?.error) {
      setErrorMessage(res.error);
    }
  };

  // Toggle item between Public and Private E2EE Vault
  const handleTogglePrivacyConfirm = async () => {
    if (!privacyModalItem) return;
    setIsTogglingPrivacy(true);
    setErrorMessage(null);
    const res = await toggleItemPrivacy(privacyModalItem.id);
    setIsTogglingPrivacy(false);
    setPrivacyModalItem(null);
    if (res?.error) {
      setErrorMessage(res.error);
    }
  };

  // Require authentication to view vault & curation
  if (!user) {
    return null;
  }

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/[0.08]">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-white flex items-center gap-2.5">
            <Bookmark className="w-5 h-5 text-zinc-400" />
            <span>Vault & Curation</span>
          </h2>
          <p className="text-xs text-zinc-500 font-mono mt-1">
            Personal recommendations, private encrypted vault, and community
            endorsements.
          </p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          {/* Export Button */}
          <button
            type="button"
            onClick={() => setIsExportModalOpen(true)}
            className="flex items-center gap-2 px-4 py-2.5 bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 hover:text-white text-xs font-mono rounded-full border border-white/[0.1] transition-all cursor-pointer min-h-[40px]"
            aria-label="Export recommendations as TXT or PDF"
          >
            <Download className="w-3.5 h-3.5 text-amber-400" />
            <span>Export</span>
          </button>

          {/* Add Recs Button */}
          <button
            type="button"
            onClick={() =>
              onOpenAddModal?.({ isPrivate: activeTab === "private" })
            }
            className="flex items-center gap-2 px-5 py-2.5 bg-white hover:bg-zinc-200 text-black text-xs font-semibold rounded-full transition-all active:scale-95 cursor-pointer min-h-[40px]"
          >
            <Plus className="w-4 h-4" />
            <span>Add Recs.</span>
          </button>
        </div>
      </div>

      {/* Error Alert */}
      {errorMessage && (
        <div className="p-3.5 bg-rose-950/60 border border-rose-500/30 text-rose-200 text-xs rounded-xl flex items-center justify-between gap-2 animate-in fade-in duration-150">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="text-rose-300 hover:text-white text-xs px-2 py-0.5 hover:bg-rose-900/50 rounded transition-colors cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Vault Error Notice */}
      {vaultError && (
        <div className="p-3.5 bg-rose-950/60 border border-rose-500/30 rounded-xl flex items-center gap-2 text-xs text-rose-200">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>Vault notice: {vaultError}</span>
        </div>
      )}

      {/* Sub-Tabs */}
      <div className="flex border-b border-white/[0.08] gap-4 sm:gap-6 overflow-x-auto no-scrollbar">
        <button
          type="button"
          onClick={() => setActiveTab("private")}
          className={`pb-3 text-xs flex items-center gap-2 border-b-2 transition-colors duration-75 cursor-pointer whitespace-nowrap min-h-[44px] ${
            activeTab === "private"
              ? "border-white text-white font-bold"
              : "border-transparent text-white font-medium hover:opacity-80"
          }`}
        >
          <Lock className="w-3.5 h-3.5 text-emerald-400" />
          <span>Private Vault</span>
        </button>


        <button
          type="button"
          onClick={() => setActiveTab("upvoted")}
          className={`pb-3 text-xs flex items-center gap-2 border-b-2 transition-colors duration-75 cursor-pointer whitespace-nowrap min-h-[44px] ${
            activeTab === "upvoted"
              ? "border-white text-white font-bold"
              : "border-transparent text-white font-medium hover:opacity-80"
          }`}
        >
          <Heart
            className={`w-3.5 h-3.5 ${activeTab === "upvoted" ? "text-rose-500 fill-rose-500" : "text-rose-400 fill-rose-400/20"}`}
          />
          <span>Upvoted</span>
        </button>
        
        <button
          type="button"
          onClick={() => setActiveTab("created")}
          className={`pb-3 text-xs flex items-center gap-2 border-b-2 transition-colors duration-75 cursor-pointer whitespace-nowrap min-h-[44px] ${
            activeTab === "created"
              ? "border-white text-white font-bold"
              : "border-transparent text-white font-medium hover:opacity-80"
          }`}
        >
          <span>Created (Public)</span>
        </button>

      </div>

      {/* Filter Toolbar: Watched Filter + Category Chips */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1 bg-black/40 border border-white/[0.08] p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setWatchedFilter("all")}
              className={`px-3 py-1 text-xs font-mono rounded-lg transition-colors cursor-pointer ${
                watchedFilter === "all"
                  ? "bg-white text-black font-semibold shadow-sm"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              All
            </button>
            <button
              type="button"
              onClick={() => setWatchedFilter("unwatched")}
              className={`px-3 py-1 text-xs font-mono rounded-lg transition-colors cursor-pointer ${
                watchedFilter === "unwatched"
                  ? "bg-white text-black font-semibold shadow-sm"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              Unwatched
            </button>
            <button
              type="button"
              onClick={() => setWatchedFilter("watched")}
              className={`px-3 py-1 text-xs font-mono rounded-lg transition-colors cursor-pointer ${
                watchedFilter === "watched"
                  ? "bg-white text-black font-semibold shadow-sm"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              Watched
            </button>
          </div>

          <span className="text-xs font-mono text-zinc-500">
            {activeTab === "created"
              ? `${filteredCreatedItems.length} recommendations`
              : activeTab === "upvoted"
                ? `${filteredUpvotedItems.length} recommendations`
                : `${filteredPrivateItems.length} recommendations`}
          </span>
        </div>

        {/* Category Chips */}
        {activeTab === "created" && (
          <CategoryFilter
            selectedCategory={createdCategory}
            onSelectCategory={setCreatedCategory}
          />
        )}
        {activeTab === "upvoted" && (
          <CategoryFilter
            selectedCategory={upvotedCategory}
            onSelectCategory={setUpvotedCategory}
          />
        )}
        {activeTab === "private" && (
          <CategoryFilter
            selectedCategory={vaultCategory}
            onSelectCategory={setVaultCategory}
          />
        )}
      </div>

      {/* TAB 1: CREATED (PUBLIC) ITEMS */}
      <div className={activeTab === "created" ? "space-y-4" : "hidden"}>
        {myItems.length === 0 ? (
          <div className="py-20 text-center bg-[#121212]/92 border border-white/[0.08] rounded-2xl p-8 space-y-4">
            <div className="w-10 h-10 rounded-full bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mx-auto text-zinc-400">
              <Bookmark className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <p className="font-display text-sm font-semibold text-white">
                You haven't added any public recommendations yet
              </p>
              <p className="text-xs text-zinc-500 max-w-sm mx-auto leading-relaxed">
                Recommend your favorite movies, anime, books, or games to place
                them on the community leaderboard.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                onOpenAddModal?.({
                  isPrivate: false,
                  category:
                    createdCategory !== "all" ? createdCategory : "movie",
                })
              }
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-white hover:bg-zinc-200 text-black text-xs font-semibold rounded-full transition-all active:scale-95 cursor-pointer min-h-[40px]"
            >
              <Plus className="w-4 h-4" />
              <span>Add First Recommendation</span>
            </button>
          </div>
        ) : filteredCreatedItems.length === 0 ? (
          <div className="py-20 text-center bg-[#121212]/92 border border-white/[0.08] rounded-2xl p-8 space-y-4">
            <Search className="w-6 h-6 text-zinc-600 mx-auto" />
            <p className="font-display text-sm font-semibold text-white">
              No recommendations found
            </p>
            <p className="text-xs text-zinc-500 max-w-sm mx-auto">
              {searchQuery?.trim()
                ? `No public recommendations matching "${searchQuery}".`
                : `You haven't added any public recommendations in "${CATEGORIES.find((c) => c.id === createdCategory)?.label || createdCategory}" yet.`}
            </p>
            {createdCategory !== "all" && (
              <button
                type="button"
                onClick={() => setCreatedCategory("all")}
                className="mt-2 px-4 py-2 bg-white/[0.08] hover:bg-white/[0.14] text-white text-xs font-semibold rounded-full transition-colors cursor-pointer min-h-[36px]"
              >
                View All ({myItems.length})
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredCreatedItems.map((item) => {
              const isMenuActive = activeMenuId === item.id;
              const isItemWatched = isWatched(item.id);

              return (
                <div
                  key={item.id}
                  data-rec-id={item.id}
                  draggable={!isTouchDevice && !searchQuery?.trim()}
                  onDragStart={(e) => handleDragStart(e, item.id)}
                  onDragOver={(e) => handleDragOver(e, item.id)}
                  onDrop={(e) => handleDrop(e, "created", item.id)}
                  onDragEnd={handleDragEnd}
                  className={`bg-[#121212]/92 hover:bg-[#171717] border border-white/[0.08] hover:border-white/[0.18] rounded-2xl ${
                    isMenuActive ? "" : "card-auto-visibility"
                  } p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all duration-150 taste-card ${
                    isMenuActive ? "relative z-30" : "relative z-0"
                  } ${isMenuActive ? "taste-card-menu-open" : ""} ${
                    isItemWatched
                      ? "opacity-50 hover:opacity-75"
                      : "opacity-100"
                  } ${dragOverItemId === item.id ? "border-amber-400/60 shadow-lg" : ""} ${
                    draggedItemId === item.id
                      ? "opacity-40 scale-[0.99] ring-1 ring-amber-400/40"
                      : ""
                  }`}
                >
                  <div className="flex items-start gap-2.5 flex-1 min-w-0">
                    {/* Drag Grip Handle */}
                    <div
                      className="shrink-0 pt-1 text-zinc-500 hover:text-zinc-300 active:text-amber-400 cursor-grab active:cursor-grabbing p-1.5 -ml-1 transition-colors select-none touch-none"
                      aria-label="Drag to reorder"
                      onTouchStart={(e) =>
                        handleTouchDragStart(e, item.id, "created")
                      }
                    >
                      <GripVertical className="w-4 h-4" />
                    </div>

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap text-[11px] font-mono text-zinc-500">
                        <span
                          className={`text-[10px] uppercase font-mono tracking-wider px-2 py-0.5 rounded-md font-medium border ${getCategoryBadgeClass(item.category)}`}
                        >
                          {item.category === "other" &&
                          item.metadata?.custom_category
                            ? item.metadata.custom_category
                            : CATEGORIES.find((c) => c.id === item.category)
                                ?.label || item.category}
                        </span>
                        {item.metadata?.year && (
                          <span>{item.metadata.year}</span>
                        )}
                        {item.metadata?.author && (
                          <span className="truncate">
                            by{" "}
                            <strong className="text-zinc-300">
                              {item.metadata.author}
                            </strong>
                          </span>
                        )}
                        {item.metadata?.platform && !/^https?:\/\//i.test(item.metadata.platform.trim()) && (
                          <span>• {item.metadata.platform}</span>
                        )}
                      </div>

                      <h3
                        className={`font-display font-bold text-sm sm:text-base break-words line-clamp-2 transition-colors duration-75 ${
                          isItemWatched
                            ? "text-zinc-500 line-through decoration-zinc-500/80 decoration-2"
                            : "text-white"
                        }`}
                      >
                        {item.title}
                      </h3>

                      {item.metadata?.note && (
                        <ExpandableNote note={item.metadata.note} />
                      )}

                      {(getSafeExternalLink(item.metadata?.channel_link) || (/^https?:\/\//i.test((item.metadata?.platform || "").trim()) && getSafeExternalLink(item.metadata?.platform))) && (
                        <a
                          href={getSafeExternalLink(item.metadata?.channel_link) || getSafeExternalLink(item.metadata?.platform)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) =>
                            openSafeExternalLink(
                              e,
                              item.metadata?.channel_link || item.metadata?.platform,
                            )
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-mono text-zinc-500 hover:text-white mt-1 transition-colors"
                        >
                          <span>Visit Link</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 self-stretch sm:self-center justify-between sm:justify-start pt-2 sm:pt-0 border-t border-white/[0.06] sm:border-t-0">
                    <div className="flex items-center gap-1 sm:hidden">
                      <span className="text-[11px] font-mono text-zinc-500">
                        {item.recommend_count}{" "}
                        {item.recommend_count === 1 ? "rec" : "recs"}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 sm:gap-2">
                      {/* Watched Tickbox Button (to the left of Share button) */}
                      <button
                        type="button"
                        onClick={() => toggleWatched(item.id)}
                        className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl border text-xs font-medium transition-all active:scale-95 duration-75 cursor-pointer min-h-[40px] select-none ${
                          isItemWatched
                            ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300"
                            : "bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.1] text-zinc-400 hover:text-zinc-200"
                        }`}
                        aria-label={
                          isItemWatched
                            ? "Mark as unwatched"
                            : "Mark as watched"
                        }
                      >
                        <span
                          className={`w-4 h-4 rounded-md border flex items-center justify-center transition-colors ${
                            isItemWatched
                              ? "bg-emerald-500 border-emerald-400 text-black"
                              : "border-zinc-500 bg-transparent"
                          }`}
                        >
                          {isItemWatched && (
                            <Check className="w-3 h-3 stroke-[3]" />
                          )}
                        </span>
                        <span className="text-[11px] font-mono hidden sm:inline">
                          {isItemWatched ? "Watched" : "Watch"}
                        </span>
                      </button>

                      {/* Share Button */}
                      <button
                        type="button"
                        onClick={() => onOpenShare?.(item)}
                        className="flex items-center gap-1.5 px-3 py-2 bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white text-xs font-medium transition-colors border border-white/[0.1] rounded-xl cursor-pointer min-h-[40px]"
                        aria-label="Share recommendation"
                      >
                        <Share2 className="w-3.5 h-3.5 text-zinc-400" />
                        <span className="hidden sm:inline">Share</span>
                      </button>

                      {/* 3-Dots Dropdown Menu */}
                      <div
                        className={`relative ${isMenuActive ? "z-40" : ""}`}
                        data-card-menu
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setActiveMenuId(isMenuActive ? null : item.id)
                          }
                          className="p-2.5 bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white border border-white/[0.1] rounded-xl cursor-pointer min-h-[40px] flex items-center justify-center transition-colors"
                          aria-label="More options"
                        >
                          <MoreVertical className="w-4 h-4 text-zinc-400" />
                        </button>

                        {isMenuActive && (
                          <div className="absolute right-0 mt-1.5 w-44 bg-[#141414] border border-white/[0.12] p-1.5 shadow-2xl rounded-2xl z-50 text-xs space-y-1 animate-in fade-in zoom-in-95 duration-100">
                            {onAskRika && !item._decryptionFailed && item.title !== "[Encrypted Item]" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  onAskRika(item);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-amber-300 hover:text-amber-200 hover:bg-amber-400/10 rounded-xl text-left transition-colors cursor-pointer min-h-[36px] font-medium"
                              >
                                <Sparkles className="w-4 h-4 text-amber-400" />
                                <span>Ask Rika</span>
                              </button>
                            )}

                            {/* Move to Top */}
                            <button
                              type="button"
                              onClick={() => {
                                setActiveMenuId(null);
                                handleMoveToTop("created", item.id);
                              }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-zinc-300 hover:text-white hover:bg-white/[0.06] rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                            >
                              <ChevronsUp className="w-4 h-4 text-amber-400" />
                              <span>Move to Top</span>
                            </button>

                            {/* Move to Bottom */}
                            <button
                              type="button"
                              onClick={() => {
                                setActiveMenuId(null);
                                handleMoveToBottom("created", item.id);
                              }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-zinc-300 hover:text-white hover:bg-white/[0.06] rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                            >
                              <ChevronsDown className="w-4 h-4 text-zinc-400" />
                              <span>Move to Bottom</span>
                            </button>

                            <div className="border-t border-white/[0.08] pt-1 mt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  setEditingItem(item);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-zinc-300 hover:text-white hover:bg-white/[0.06] rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                              >
                                <Edit3 className="w-4 h-4 text-zinc-400" />
                                <span>Edit</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  setPrivacyModalItem(item);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-zinc-300 hover:text-white hover:bg-white/[0.06] rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                              >
                                <Lock className="w-4 h-4 text-zinc-400" />
                                <span>Make Private</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  setDeleteConfirmItem(item);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-rose-400 hover:bg-rose-500/10 rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                              >
                                <Trash2 className="w-4 h-4" />
                                <span>Delete</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* TAB 2: UPVOTED ITEMS */}
      <div className={activeTab === "upvoted" ? "space-y-4" : "hidden"}>
        {upvotedItems.length === 0 ? (
          <div className="py-20 text-center bg-[#121212]/92 border border-white/[0.08] rounded-2xl p-8 space-y-4">
            <Heart className="w-8 h-8 text-rose-500/40 mx-auto" />
            <p className="font-display text-sm font-semibold text-white">
              No upvoted recommendations yet
            </p>
            <p className="text-xs text-zinc-500 max-w-sm mx-auto leading-relaxed">
              Browse the community leaderboard and endorse titles you love.
            </p>
          </div>
        ) : filteredUpvotedItems.length === 0 ? (
          <div className="py-20 text-center bg-[#121212]/92 border border-white/[0.08] rounded-2xl p-8 space-y-4">
            <Search className="w-6 h-6 text-zinc-600 mx-auto" />
            <p className="font-display text-sm font-semibold text-white">
              No upvoted recommendations found
            </p>
            <p className="text-xs text-zinc-500 max-w-sm mx-auto">
              {searchQuery?.trim()
                ? `No upvoted recommendations matching "${searchQuery}".`
                : `No upvoted items match the selected filter.`}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredUpvotedItems.map((item) => {
              const isMenuActive = activeMenuId === item.id;
              const isItemWatched = isWatched(item.id);

              return (
                <div
                  key={item.id}
                  data-rec-id={item.id}
                  draggable={!isTouchDevice && !searchQuery?.trim()}
                  onDragStart={(e) => handleDragStart(e, item.id)}
                  onDragOver={(e) => handleDragOver(e, item.id)}
                  onDrop={(e) => handleDrop(e, "upvoted", item.id)}
                  onDragEnd={handleDragEnd}
                  className={`bg-[#121212]/92 hover:bg-[#171717] border border-white/[0.08] hover:border-white/[0.18] rounded-2xl ${
                    isMenuActive ? "" : "card-auto-visibility"
                  } p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all duration-150 taste-card ${
                    isMenuActive ? "relative z-30" : "relative z-0"
                  } ${isMenuActive ? "taste-card-menu-open" : ""} ${
                    isItemWatched
                      ? "opacity-50 hover:opacity-75"
                      : "opacity-100"
                  } ${dragOverItemId === item.id ? "border-amber-400/60 shadow-lg" : ""} ${
                    draggedItemId === item.id
                      ? "opacity-40 scale-[0.99] ring-1 ring-amber-400/40"
                      : ""
                  }`}
                >
                  <div className="flex items-start gap-2.5 flex-1 min-w-0">
                    {/* Drag Grip Handle */}
                    <div
                      className="shrink-0 pt-1 text-zinc-500 hover:text-zinc-300 active:text-amber-400 cursor-grab active:cursor-grabbing p-1.5 -ml-1 transition-colors select-none touch-none"
                      aria-label="Drag to reorder"
                      onTouchStart={(e) =>
                        handleTouchDragStart(e, item.id, "upvoted")
                      }
                    >
                      <GripVertical className="w-4 h-4" />
                    </div>

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap text-[11px] font-mono text-zinc-500">
                        <span
                          className={`text-[10px] uppercase font-mono tracking-wider px-2 py-0.5 rounded-md font-medium border ${getCategoryBadgeClass(item.category)}`}
                        >
                          {item.category === "other" &&
                          item.metadata?.custom_category
                            ? item.metadata.custom_category
                            : CATEGORIES.find((c) => c.id === item.category)
                                ?.label || item.category}
                        </span>
                        {item.metadata?.year && (
                          <span>{item.metadata.year}</span>
                        )}
                        {item.metadata?.author && (
                          <span className="truncate">
                            by{" "}
                            <strong className="text-zinc-300">
                              {item.metadata.author}
                            </strong>
                          </span>
                        )}
                        {item.metadata?.platform && !/^https?:\/\//i.test(item.metadata.platform.trim()) && (
                          <span>• {item.metadata.platform}</span>
                        )}
                        {item.creator?.username && (
                          <span className="hidden sm:inline-flex items-center gap-1.5">
                            <span>•</span>
                            <button
                              type="button"
                              onClick={() =>
                                onSelectUser
                                  ? onSelectUser(item.creator)
                                  : window.location.assign(
                                      `/u/${item.creator.username}`,
                                    )
                              }
                              className="inline-flex items-center gap-1 text-[11px] font-mono text-zinc-400 hover:text-white transition-colors cursor-pointer"
                              aria-label={`View @${item.creator.username}'s profile`}
                            >
                              <img
                                src={getAvatarUrl(
                                  item.creator.avatar_url,
                                  item.creator.display_name ||
                                    item.creator.username,
                                )}
                                alt=""
                                className="w-3.5 h-3.5 object-cover rounded-full shrink-0"
                                onError={(e) => {
                                  e.currentTarget.src = getAvatarUrl(
                                    null,
                                    item.creator.display_name ||
                                      item.creator.username,
                                  );
                                }}
                              />
                              <span>@{item.creator.username}</span>
                            </button>
                          </span>
                        )}
                      </div>

                      <h3
                        className={`font-display font-bold text-sm sm:text-base break-words line-clamp-2 transition-colors duration-75 ${
                          isItemWatched
                            ? "text-zinc-500 line-through decoration-zinc-500/80 decoration-2"
                            : "text-white"
                        }`}
                      >
                        {item.title}
                      </h3>

                      {item.metadata?.note && (
                        <ExpandableNote note={item.metadata.note} />
                      )}

                      {(getSafeExternalLink(item.metadata?.channel_link) || (/^https?:\/\//i.test((item.metadata?.platform || "").trim()) && getSafeExternalLink(item.metadata?.platform))) && (
                        <a
                          href={getSafeExternalLink(item.metadata?.channel_link) || getSafeExternalLink(item.metadata?.platform)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) =>
                            openSafeExternalLink(
                              e,
                              item.metadata?.channel_link || item.metadata?.platform,
                            )
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-mono text-zinc-500 hover:text-white mt-1 transition-colors"
                        >
                          <span>Visit Link</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 self-stretch sm:self-center justify-between sm:justify-start pt-2 sm:pt-0 border-t border-white/[0.06] sm:border-t-0">
                    <div className="flex items-center gap-1.5 sm:hidden">
                      {item.creator?.username && (
                        <button
                          type="button"
                          onClick={() =>
                            onSelectUser
                              ? onSelectUser(item.creator)
                              : window.location.assign(
                                  `/u/${item.creator.username}`,
                                )
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-mono text-zinc-400 hover:text-white transition-colors cursor-pointer"
                          aria-label={`View @${item.creator.username}'s profile`}
                        >
                          <img
                            src={getAvatarUrl(
                              item.creator.avatar_url,
                              item.creator.display_name ||
                                item.creator.username,
                            )}
                            alt=""
                            className="w-3.5 h-3.5 object-cover rounded-full shrink-0"
                            onError={(e) => {
                              e.currentTarget.src = getAvatarUrl(
                                null,
                                item.creator.display_name ||
                                  item.creator.username,
                              );
                            }}
                          />
                          <span>@{item.creator.username}</span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 sm:gap-2">
                      {/* Watched Tickbox Button (to the left of Share button) */}
                      <button
                        type="button"
                        onClick={() => toggleWatched(item.id)}
                        className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl border text-xs font-medium transition-all active:scale-95 duration-75 cursor-pointer min-h-[40px] select-none ${
                          isItemWatched
                            ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300"
                            : "bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.1] text-zinc-400 hover:text-zinc-200"
                        }`}
                        aria-label={
                          isItemWatched
                            ? "Mark as unwatched"
                            : "Mark as watched"
                        }
                      >
                        <span
                          className={`w-4 h-4 rounded-md border flex items-center justify-center transition-colors ${
                            isItemWatched
                              ? "bg-emerald-500 border-emerald-400 text-black"
                              : "border-zinc-500 bg-transparent"
                          }`}
                        >
                          {isItemWatched && (
                            <Check className="w-3 h-3 stroke-[3]" />
                          )}
                        </span>
                        <span className="text-[11px] font-mono hidden sm:inline">
                          {isItemWatched ? "Watched" : "Watch"}
                        </span>
                      </button>

                      {/* Share Button */}
                      <button
                        type="button"
                        onClick={() => onOpenShare?.(item)}
                        className="flex items-center gap-1.5 px-3 py-2 bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white text-xs font-medium transition-colors border border-white/[0.1] rounded-xl cursor-pointer min-h-[40px]"
                        aria-label="Share recommendation"
                      >
                        <Share2 className="w-3.5 h-3.5 text-zinc-400" />
                        <span className="hidden sm:inline">Share</span>
                      </button>

                      {/* Compact Upvote Button */}
                      <button
                        type="button"
                        onClick={() => toggleRecommend(item.id)}
                        className="flex items-center gap-1.5 px-3 py-2 bg-amber-400 hover:bg-amber-300 text-black text-xs font-mono font-bold rounded-xl transition-all active:scale-95 duration-75 cursor-pointer min-h-[40px] select-none shadow-[0_0_12px_rgba(251,191,36,0.18)]"
                        aria-label="Remove upvote"
                      >
                        <ArrowBigUp className="w-4 h-4 fill-black stroke-black shrink-0" />
                        <span className="font-bold tabular-nums">
                          {item.recommend_count}
                        </span>
                      </button>

                      {/* 3-Dots Dropdown Menu */}
                      <div
                        className={`relative ${isMenuActive ? "z-40" : ""}`}
                        data-card-menu
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setActiveMenuId(isMenuActive ? null : item.id)
                          }
                          className="p-2.5 bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white border border-white/[0.1] rounded-xl cursor-pointer min-h-[40px] flex items-center justify-center transition-colors"
                          aria-label="More options"
                        >
                          <MoreVertical className="w-4 h-4 text-zinc-400" />
                        </button>

                        {isMenuActive && (
                          <div className="absolute right-0 mt-1.5 w-44 bg-[#141414] border border-white/[0.12] p-1.5 shadow-2xl rounded-2xl z-50 text-xs space-y-1 animate-in fade-in zoom-in-95 duration-100">
                            {onAskRika && !item._decryptionFailed && item.title !== "[Encrypted Item]" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  onAskRika(item);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-amber-300 hover:text-amber-200 hover:bg-amber-400/10 rounded-xl text-left transition-colors cursor-pointer min-h-[36px] font-medium"
                              >
                                <Sparkles className="w-4 h-4 text-amber-400" />
                                <span>Ask Rika</span>
                              </button>
                            )}

                            {/* Move to Top */}
                            <button
                              type="button"
                              onClick={() => {
                                setActiveMenuId(null);
                                handleMoveToTop("upvoted", item.id);
                              }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-zinc-300 hover:text-white hover:bg-white/[0.06] rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                            >
                              <ChevronsUp className="w-4 h-4 text-amber-400" />
                              <span>Move to Top</span>
                            </button>

                            {/* Move to Bottom */}
                            <button
                              type="button"
                              onClick={() => {
                                setActiveMenuId(null);
                                handleMoveToBottom("upvoted", item.id);
                              }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-zinc-300 hover:text-white hover:bg-white/[0.06] rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                            >
                              <ChevronsDown className="w-4 h-4 text-zinc-400" />
                              <span>Move to Bottom</span>
                            </button>

                            {/* Remove Upvote */}
                            <div className="border-t border-white/[0.08] pt-1 mt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  toggleRecommend(item.id);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-rose-400 hover:bg-rose-500/10 rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                              >
                                <ArrowBigUp className="w-4 h-4 fill-rose-400/20 stroke-rose-400" />
                                <span>Remove Upvote</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* TAB 3: PRIVATE VAULT */}
      <div className={activeTab === "private" ? "space-y-4" : "hidden"}>
        {myPrivateItems.length === 0 ? (
          <div className="py-20 text-center bg-[#121212]/92 border border-white/[0.08] rounded-2xl p-8 space-y-4">
            <div className="w-10 h-10 rounded-full bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mx-auto text-zinc-400">
              <Lock className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <p className="font-display text-sm font-semibold text-white">
                Your private vault is empty
              </p>
              <p className="text-xs text-zinc-500 max-w-sm mx-auto leading-relaxed">
                Save your guilty pleasures or private watchlist items here.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                onOpenAddModal?.({
                  isPrivate: true,
                  category: vaultCategory !== "all" ? vaultCategory : "movie",
                })
              }
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-white hover:bg-zinc-200 text-black text-xs font-semibold rounded-full transition-all active:scale-95 cursor-pointer min-h-[40px]"
            >
              <Plus className="w-4 h-4" />
              <span>Add Private Recommendation</span>
            </button>
          </div>
        ) : filteredPrivateItems.length === 0 ? (
          <div className="py-20 text-center bg-[#121212]/92 border border-white/[0.08] rounded-2xl p-8 space-y-4">
            <Search className="w-6 h-6 text-zinc-600 mx-auto" />
            <p className="font-display text-sm font-semibold text-white">
              No private recommendations found
            </p>
            <p className="text-xs text-zinc-500 max-w-sm mx-auto">
              {searchQuery?.trim()
                ? `No private items matching "${searchQuery}" in this category.`
                : `You haven't added any private recommendations in "${CATEGORIES.find((c) => c.id === vaultCategory)?.label || vaultCategory}" yet.`}
            </p>
            {vaultCategory !== "all" && (
              <button
                type="button"
                onClick={() => setVaultCategory("all")}
                className="mt-2 px-4 py-2 bg-white/[0.08] hover:bg-white/[0.14] text-white text-xs font-semibold rounded-full transition-colors cursor-pointer min-h-[36px]"
              >
                View All ({myPrivateItems.length})
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredPrivateItems.map((item) => {
              const isMenuActive = activeMenuId === item.id;
              const isItemWatched = isWatched(item.id);

              return (
                <div
                  key={item.id}
                  data-rec-id={item.id}
                  draggable={!isTouchDevice && !searchQuery?.trim()}
                  onDragStart={(e) => handleDragStart(e, item.id)}
                  onDragOver={(e) => handleDragOver(e, item.id)}
                  onDrop={(e) => handleDrop(e, "private", item.id)}
                  onDragEnd={handleDragEnd}
                  className={`bg-[#121212]/92 hover:bg-[#171717] border border-white/[0.08] hover:border-white/[0.18] rounded-2xl ${
                    isMenuActive ? "" : "card-auto-visibility"
                  } p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all duration-150 taste-card ${
                    isMenuActive ? "relative z-30" : "relative z-0"
                  } ${isMenuActive ? "taste-card-menu-open" : ""} ${
                    isItemWatched
                      ? "opacity-50 hover:opacity-75"
                      : "opacity-100"
                  } ${dragOverItemId === item.id ? "border-amber-400/60 shadow-lg" : ""} ${
                    draggedItemId === item.id
                      ? "opacity-40 scale-[0.99] ring-1 ring-amber-400/40"
                      : ""
                  }`}
                >
                  <div className="flex items-start gap-2.5 flex-1 min-w-0">
                    {/* Drag Grip Handle */}
                    <div
                      className="shrink-0 pt-1 text-zinc-500 hover:text-zinc-300 active:text-amber-400 cursor-grab active:cursor-grabbing p-1.5 -ml-1 transition-colors select-none touch-none"
                      aria-label="Drag to reorder"
                      onTouchStart={(e) =>
                        handleTouchDragStart(e, item.id, "private")
                      }
                    >
                      <GripVertical className="w-4 h-4" />
                    </div>

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap text-[11px] font-mono text-zinc-500">
                        <span
                          className={`text-[10px] uppercase font-mono tracking-wider px-2 py-0.5 rounded-md font-medium border ${getCategoryBadgeClass(item.category)}`}
                        >
                          {item.category === "other" &&
                          item.metadata?.custom_category
                            ? item.metadata.custom_category
                            : CATEGORIES.find((c) => c.id === item.category)
                                ?.label || item.category}
                        </span>
                        {item.metadata?.year && (
                          <span>{item.metadata.year}</span>
                        )}
                        {item.metadata?.author && (
                          <span className="truncate">
                            by{" "}
                            <strong className="text-zinc-300">
                              {item.metadata.author}
                            </strong>
                          </span>
                        )}
                        {item.metadata?.platform && !/^https?:\/\//i.test(item.metadata.platform.trim()) && (
                          <span>• {item.metadata.platform}</span>
                        )}
                      </div>

                      <h3
                        className={`font-display font-bold text-sm sm:text-base break-words line-clamp-2 transition-colors duration-75 ${
                          isItemWatched
                            ? "text-zinc-500 line-through decoration-zinc-500/80 decoration-2"
                            : "text-white"
                        }`}
                      >
                        {item.title}
                      </h3>

                      {item.metadata?.note && (
                        <ExpandableNote note={item.metadata.note} />
                      )}

                      {(getSafeExternalLink(item.metadata?.channel_link) || (/^https?:\/\//i.test((item.metadata?.platform || "").trim()) && getSafeExternalLink(item.metadata?.platform))) && (
                        <a
                          href={getSafeExternalLink(item.metadata?.channel_link) || getSafeExternalLink(item.metadata?.platform)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) =>
                            openSafeExternalLink(
                              e,
                              item.metadata?.channel_link || item.metadata?.platform,
                            )
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-mono text-zinc-500 hover:text-white mt-1 transition-colors"
                        >
                          <span>Visit Link</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 self-stretch sm:self-center justify-between sm:justify-start pt-2 sm:pt-0 border-t border-white/[0.06] sm:border-t-0">
                    {/* Bottom Left Badge (Private) */}
                    <div className="flex items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                        <Lock className="w-3 h-3 text-emerald-400" />
                        <span>Private</span>
                      </span>
                    </div>

                    {/* Right-aligned Actions Group: Watched, Share, 3-Dots */}
                    <div className="flex items-center gap-1.5 sm:gap-2">
                      {/* Watched Tickbox Button (to the left of Share button) */}
                      <button
                        type="button"
                        onClick={() => toggleWatched(item.id)}
                        className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl border text-xs font-medium transition-all active:scale-95 duration-75 cursor-pointer min-h-[40px] select-none ${
                          isItemWatched
                            ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300"
                            : "bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.1] text-zinc-400 hover:text-zinc-200"
                        }`}
                        aria-label={
                          isItemWatched
                            ? "Mark as unwatched"
                            : "Mark as watched"
                        }
                      >
                        <span
                          className={`w-4 h-4 rounded-md border flex items-center justify-center transition-colors ${
                            isItemWatched
                              ? "bg-emerald-500 border-emerald-400 text-black"
                              : "border-zinc-500 bg-transparent"
                          }`}
                        >
                          {isItemWatched && (
                            <Check className="w-3 h-3 stroke-[3]" />
                          )}
                        </span>
                        <span className="text-[11px] font-mono hidden sm:inline">
                          {isItemWatched ? "Watched" : "Watch"}
                        </span>
                      </button>

                      {/* Share Button */}
                      <button
                        type="button"
                        disabled={
                          !(
                            item._isDecrypted ||
                            (item.title && item.title !== "[Encrypted Item]")
                          )
                        }
                        onClick={() => onOpenShare?.(item)}
                        className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium transition-colors border rounded-xl min-h-[40px] ${
                          !(
                            item._isDecrypted ||
                            (item.title && item.title !== "[Encrypted Item]")
                          )
                            ? "bg-white/[0.02] text-zinc-600 border-white/[0.04] cursor-not-allowed"
                            : "bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white border-white/[0.1] cursor-pointer"
                        }`}
                        aria-label="Share privately with a friend"
                      >
                        <Share2 className="w-3.5 h-3.5 text-zinc-400" />
                        <span className="hidden sm:inline">Share</span>
                      </button>

                      {/* 3-Dots Dropdown Menu */}
                      <div
                        className={`relative ${isMenuActive ? "z-40" : ""}`}
                        data-card-menu
                      >
                        <button
                          type="button"
                          disabled={
                            !(
                              item._isDecrypted ||
                              (item.title && item.title !== "[Encrypted Item]")
                            )
                          }
                          onClick={() =>
                            setActiveMenuId(isMenuActive ? null : item.id)
                          }
                          className={`p-2.5 border rounded-xl min-h-[40px] flex items-center justify-center transition-colors ${
                            !(
                              item._isDecrypted ||
                              (item.title && item.title !== "[Encrypted Item]")
                            )
                              ? "bg-white/[0.02] text-zinc-600 border-white/[0.04] cursor-not-allowed"
                              : "bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white border-white/[0.1] cursor-pointer"
                          }`}
                          aria-label="More options"
                        >
                          <MoreVertical className="w-4 h-4 text-zinc-400" />
                        </button>

                        {isMenuActive && (
                          <div className="absolute right-0 mt-1.5 w-44 bg-[#141414] border border-white/[0.12] p-1.5 shadow-2xl rounded-2xl z-50 text-xs space-y-1 animate-in fade-in zoom-in-95 duration-100">
                            {onAskRika && !item._decryptionFailed && item.title !== "[Encrypted Item]" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  onAskRika(item);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-amber-300 hover:text-amber-200 hover:bg-amber-400/10 rounded-xl text-left transition-colors cursor-pointer min-h-[36px] font-medium"
                              >
                                <Sparkles className="w-4 h-4 text-amber-400" />
                                <span>Ask Rika</span>
                              </button>
                            )}

                            {/* Move to Top */}
                            <button
                              type="button"
                              onClick={() => {
                                setActiveMenuId(null);
                                handleMoveToTop("private", item.id);
                              }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-zinc-300 hover:text-white hover:bg-white/[0.06] rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                            >
                              <ChevronsUp className="w-4 h-4 text-amber-400" />
                              <span>Move to Top</span>
                            </button>

                            {/* Move to Bottom */}
                            <button
                              type="button"
                              onClick={() => {
                                setActiveMenuId(null);
                                handleMoveToBottom("private", item.id);
                              }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-zinc-300 hover:text-white hover:bg-white/[0.06] rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                            >
                              <ChevronsDown className="w-4 h-4 text-zinc-400" />
                              <span>Move to Bottom</span>
                            </button>

                            <div className="border-t border-white/[0.08] pt-1 mt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  setEditingItem(item);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-zinc-300 hover:text-white hover:bg-white/[0.06] rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                              >
                                <Edit3 className="w-4 h-4 text-zinc-400" />
                                <span>Edit</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  setPrivacyModalItem(item);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-zinc-300 hover:text-white hover:bg-white/[0.06] rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                              >
                                <Globe className="w-4 h-4 text-zinc-400" />
                                <span>Make Public</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  setDeleteConfirmItem(item);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-rose-400 hover:bg-rose-500/10 rounded-xl text-left transition-colors cursor-pointer min-h-[36px]"
                              >
                                <Trash2 className="w-4 h-4" />
                                <span>Delete</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Export Recommendations Modal */}
      <ExportRecsModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        userProfile={profile}
        myItems={getEffectiveList("created")}
        upvotedItems={getEffectiveList("upvoted")}
        myPrivateItems={getEffectiveList("private")}
        onToast={onToast}
      />

      {/* Edit Recommendation Modal */}
      {editingItem && (
        <EditRecommendationModal
          item={editingItem}
          isOpen={Boolean(editingItem)}
          onClose={() => setEditingItem(null)}
          onSuccess={() => setEditingItem(null)}
        />
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirmItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-xs animate-in fade-in duration-150"
          onMouseDown={(e) => {
            backdropMouseDownRef.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            if (
              e.target === e.currentTarget &&
              backdropMouseDownRef.current &&
              !deletingId
            ) {
              setDeleteConfirmItem(null);
            }
            backdropMouseDownRef.current = false;
          }}
        >
          <div
            className="w-full max-w-sm bg-[#121212] border border-white/[0.12] rounded-2xl p-6 shadow-2xl space-y-4 text-white"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-dialog-title"
          >
            <div className="space-y-1">
              <h3
                id="delete-dialog-title"
                className="font-display font-bold text-base text-white"
              >
                Delete Recommendation?
              </h3>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Are you sure you want to delete{" "}
                <strong className="text-zinc-200">
                  "{deleteConfirmItem.title}"
                </strong>
                ? This action cannot be undone.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => setDeleteConfirmItem(null)}
                className="px-4 py-2 text-xs font-medium text-zinc-400 hover:text-white rounded-xl transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => handleDelete(deleteConfirmItem.id)}
                className="px-4 py-2 text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded-xl transition-colors cursor-pointer flex items-center gap-1.5"
              >
                {deletingId ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : null}
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Privacy Toggle Modal */}
      {privacyModalItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-xs animate-in fade-in duration-150"
          onMouseDown={(e) => {
            backdropMouseDownRef.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            if (
              e.target === e.currentTarget &&
              backdropMouseDownRef.current &&
              !isTogglingPrivacy
            ) {
              setPrivacyModalItem(null);
            }
            backdropMouseDownRef.current = false;
          }}
        >
          <div
            className="w-full max-w-sm bg-[#121212] border border-white/[0.12] rounded-2xl p-6 shadow-2xl space-y-4 text-white"
            role="dialog"
            aria-modal="true"
            aria-labelledby="privacy-dialog-title"
          >
            <div className="space-y-1">
              <h3
                id="privacy-dialog-title"
                className="font-display font-bold text-base text-white flex items-center gap-2"
              >
                {privacyModalItem.is_private ? (
                  <>
                    <Globe className="w-4 h-4 text-amber-400" />
                    <span>Publish to Public Feed?</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-4 h-4 text-emerald-400" />
                    <span>Move to Private Vault?</span>
                  </>
                )}
              </h3>
              <p className="text-xs text-zinc-400 leading-relaxed">
                {privacyModalItem.is_private
                  ? `"${privacyModalItem.title}" will become visible on the public community leaderboard.`
                  : `"${privacyModalItem.title}" will be encrypted with your local AES-256 key and removed from the public leaderboard.`}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={isTogglingPrivacy}
                onClick={() => setPrivacyModalItem(null)}
                className="px-4 py-2 text-xs font-medium text-zinc-400 hover:text-white rounded-xl transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isTogglingPrivacy}
                onClick={handleTogglePrivacyConfirm}
                className="px-4 py-2 text-xs font-semibold bg-white text-black hover:bg-zinc-200 rounded-xl transition-colors cursor-pointer flex items-center gap-1.5"
              >
                {isTogglingPrivacy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : null}
                <span>Confirm</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
