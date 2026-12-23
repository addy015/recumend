import React, { memo, useState, useRef, useEffect } from "react";
import { ArrowBigUp, ExternalLink, Lock, Share2, MoreVertical, Sparkles } from "lucide-react";
import { useItems } from "../context/ItemContext";
import { useAuth } from "../context/AuthContext";
import { CATEGORIES, getCategoryBadgeClass } from "../constants/categories";
import {
  getAvatarUrl,
  getSafeExternalLink,
  openSafeExternalLink,
} from "../lib/avatar";
import ExpandableNote from "./ExpandableNote";

// Individual recommendation card showing rank (in leaderboard), title, creator, and upvote button
function ItemCard({
  item,
  rank = null,
  onSelectUser,
  isLeaderboard = false,
  onOpenShare,
  onAskRika,
}) {
  const { userRecs, toggleRecommend } = useItems();
  const { user, signInWithGoogle } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    const handleKey = (e) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [menuOpen]);

  // The creator's upvote is permanently locked at +1
  const isOwner = Boolean(user?.id && item.created_by === user.id);
  const isRecommended = isOwner || userRecs.has(item.id);

  // Toggle upvote or prompt login for visitors
  const handleVote = () => {
    if (!user) {
      signInWithGoogle();
      return;
    }
    if (isOwner) return;
    toggleRecommend(item.id);
  };

  // Resolve display category label (including custom labels for 'other')
  const categoryObj = CATEGORIES.find((c) => c.id === item.category);
  const displayCategory =
    item.category === "other" && item.metadata?.custom_category
      ? item.metadata.custom_category
      : categoryObj?.label || item.category;

  const formattedRank = rank ? String(rank).padStart(2, "0") : null;
  const note = item.metadata?.note?.trim() || "";
  const hasNote = Boolean(note);
  const rawPlatform = item.metadata?.platform?.trim() || "";
  const platformAsUrl = /^https?:\/\//i.test(rawPlatform)
    ? getSafeExternalLink(rawPlatform)
    : null;
  const displayPlatform = platformAsUrl ? "" : rawPlatform;
  const externalLink =
    getSafeExternalLink(item.metadata?.channel_link) || platformAsUrl;

  return (
    <article
      className={`group rounded-2xl ${
        menuOpen ? "relative z-30 taste-card-menu-open" : "relative z-0 card-auto-visibility"
      } flex flex-col sm:flex-row items-stretch sm:items-start justify-between gap-3 sm:gap-4 transition-all duration-150 shadow-sm taste-card ${
        hasNote ? "p-4 sm:p-5" : "py-3.5 px-4 sm:py-3.5 sm:px-5"
      } ${
        isLeaderboard && rank === 1
          ? "bg-gradient-to-r from-rose-950/35 via-[#141414]/85 to-[#121212]/92 border border-rose-500/30 hover:border-rose-500/50"
          : isLeaderboard && rank === 2
            ? "bg-gradient-to-r from-slate-900/45 via-[#131416]/85 to-[#121212]/92 border border-slate-400/25 hover:border-slate-300/40"
            : isLeaderboard && rank === 3
              ? "bg-gradient-to-r from-amber-950/30 via-[#141312]/85 to-[#121212]/92 border border-amber-700/25 hover:border-amber-600/35"
              : "bg-[#121212]/92 hover:bg-[#171717] border border-white/[0.08] hover:border-white/[0.18]"
      }`}
    >
      <div className="flex items-start gap-3 sm:gap-4 flex-1 min-w-0">
        {formattedRank && (
          <div className="hidden sm:block shrink-0 pt-0.5 select-none w-6 sm:w-7 text-right">
            <span
              className={`font-mono text-xs sm:text-sm tabular-nums tracking-tighter ${
                isLeaderboard && rank === 1
                  ? "text-amber-400 font-black"
                  : isLeaderboard && rank === 2
                    ? "text-slate-200 font-extrabold"
                    : isLeaderboard && rank === 3
                      ? "text-amber-600 font-bold"
                      : "text-zinc-600 font-medium group-hover:text-zinc-400"
              }`}
            >
              {formattedRank}
            </span>
          </div>
        )}

        {/* Main Content Column */}
        <div
          className={`flex-1 min-w-0 ${hasNote ? "space-y-1.5" : "space-y-1"}`}
        >
          {/* Quiet Inline Metadata Strip */}
          <div className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-500 flex-wrap">
            {formattedRank && (
              <span
                className={`sm:hidden font-mono text-xs tabular-nums tracking-tighter mr-0.5 ${
                  isLeaderboard && rank === 1
                    ? "text-amber-400 font-black"
                    : isLeaderboard && rank === 2
                      ? "text-slate-200 font-extrabold"
                      : isLeaderboard && rank === 3
                        ? "text-amber-600 font-bold"
                        : "text-zinc-500 font-semibold"
                }`}
              >
                {formattedRank}
              </span>
            )}

            <span
              className={`text-[10px] font-medium uppercase tracking-wider px-2 py-0.5 rounded-md border ${getCategoryBadgeClass(
                item.category,
              )}`}
            >
              {displayCategory}
            </span>

            {item.metadata?.year && <span>· {item.metadata.year}</span>}

            {item.metadata?.author && (
              <span className="truncate">
                · by{" "}
                <strong className="text-zinc-300 font-medium">
                  {item.metadata.author}
                </strong>
              </span>
            )}

            {displayPlatform && <span>· {displayPlatform}</span>}

            {item.is_private && (
              <span className="inline-flex items-center gap-1 text-emerald-400">
                · <Lock className="w-3 h-3" /> Private
              </span>
            )}

            {isOwner && !item.is_private && (
              <span className="text-amber-400/90">· Yours</span>
            )}
          </div>

          {/* Hero Title */}
          <h3 className="font-display text-sm sm:text-base font-bold text-white group-hover:text-white transition-colors tracking-tight leading-snug break-words">
            {item.title}
          </h3>

          {/* Recommender Note */}
          {hasNote && (
            <div className="pt-1">
              <ExpandableNote note={note} className="mt-0" />
            </div>
          )}

          {/* External Link */}
          {externalLink && (
            <div className="pt-0.5">
              <a
                href={externalLink}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) =>
                  openSafeExternalLink(e, externalLink)
                }
                className="inline-flex items-center gap-1 text-[11px] font-mono text-zinc-500 hover:text-white transition-colors"
              >
                <span>Visit link</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}
        </div>
      </div>

      {/* Action Buttons & Curator Footer on Mobile / Inline on Desktop */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 self-stretch sm:self-center justify-between sm:justify-end pt-2 sm:pt-0 border-t border-white/[0.06] sm:border-t-0">
        {/* Creator Username (Bottom left on mobile, hidden on desktop if empty) */}
        <div className="flex items-center gap-1.5 min-w-0 flex-1 sm:flex-none">
          {item.creator?.username ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSelectUser?.(item.creator);
              }}
              className="flex items-center gap-1.5 font-mono text-[11px] text-zinc-500 hover:text-white transition-colors cursor-pointer group/user py-1 min-w-0 max-w-full"
              aria-label={`View @${item.creator.username}'s public profile`}
            >
              <img
                src={getAvatarUrl(
                  item.creator.avatar_url,
                  item.creator.display_name || item.creator.username,
                )}
                alt=""
                className="w-4 h-4 object-cover rounded-full shrink-0"
                onError={(e) => {
                  e.currentTarget.src = getAvatarUrl(
                    null,
                    item.creator.display_name || item.creator.username,
                  );
                }}
              />
              <span>
                <span className="text-zinc-600">@</span>
                <span className="hover:underline text-zinc-400 group-hover/user:text-white">
                  {item.creator.username}
                </span>
              </span>
            </button>
          ) : (
            <span />
          )}
        </div>

        {/* Buttons: Share & Upvote */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          {/* Share Button */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (!user) {
                signInWithGoogle();
                return;
              }
              onOpenShare?.(item);
            }}
            className="flex items-center gap-1.5 px-3 py-2 bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white text-xs font-medium transition-colors border border-white/[0.1] rounded-xl cursor-pointer min-h-[40px]"
            aria-label="Share recommendation"
          >
            <Share2 className="w-3.5 h-3.5 text-zinc-400" />
            <span className="hidden sm:inline">Share</span>
          </button>

          {/* Upvote Button */}
          <button
            type="button"
            onClick={handleVote}
            disabled={isOwner || item.is_private}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-mono font-bold rounded-xl transition-all active:scale-95 duration-75 select-none min-h-[40px] shrink-0 border ${
              item.is_private
                ? "bg-white/[0.02] border-white/[0.04] text-zinc-600 cursor-not-allowed opacity-40"
                : isOwner
                  ? "bg-amber-400/10 border-amber-400/25 text-amber-300 cursor-default"
                  : isRecommended
                    ? "bg-amber-400 hover:bg-amber-300 text-black border-amber-400 cursor-pointer"
                    : "bg-white/[0.04] hover:bg-amber-400/10 text-zinc-300 hover:text-amber-300 border-white/[0.1] hover:border-amber-400/30 cursor-pointer"
            }`}
            aria-label={
              item.is_private
                ? "Private item"
                : isOwner
                  ? "Created by you (locked)"
                  : isRecommended
                    ? "Remove recommendation"
                    : "Upvote recommendation"
            }
          >
            <ArrowBigUp
              className={`w-4 h-4 shrink-0 transition-transform duration-75 ${
                isRecommended && !item.is_private
                  ? "fill-black stroke-black"
                  : isOwner
                    ? "fill-amber-400 stroke-amber-400"
                    : "text-zinc-400"
              }`}
            />
            <span className="tabular-nums font-bold">
              {item.recommend_count}
            </span>
            {isOwner && !item.is_private && (
              <span className="text-[9px] font-mono text-amber-400/90 uppercase font-semibold leading-none tracking-tight hidden sm:inline">
                Lock
              </span>
            )}
          </button>

          {/* 3-Dot More Menu (Ask Rika) */}
          {onAskRika && (
            <div className={`relative ${menuOpen ? "z-40" : ""}`} ref={menuRef}>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen((prev) => !prev);
                }}
                className="p-2.5 bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white border border-white/[0.1] rounded-xl cursor-pointer min-h-[40px] flex items-center justify-center transition-colors"
                aria-label="More options"
              >
                <MoreVertical className="w-4 h-4 text-zinc-400" />
              </button>

              {menuOpen && (
                <div className="absolute right-0 mt-1.5 w-44 bg-[#141414] border border-white/[0.12] p-1.5 shadow-2xl rounded-2xl z-50 text-xs space-y-1 animate-in fade-in zoom-in-95 duration-100">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setMenuOpen(false);
                      onAskRika(item);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-amber-300 hover:text-amber-200 hover:bg-amber-400/10 rounded-xl text-left transition-colors cursor-pointer min-h-[36px] font-medium"
                  >
                    <Sparkles className="w-4 h-4 text-amber-400" />
                    <span>Ask Rika</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

export default memo(ItemCard);
