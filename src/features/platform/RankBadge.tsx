import { Shield } from "lucide-react";
import type { LeagueRank } from "../../domain/platform/types";

export function RankBadge({ rank }: { rank?: LeagueRank }) {
  const tier = rank?.tier ?? "Unranked";
  return <span className={`league-badge league-badge--${tier.toLowerCase()}`}><Shield size={14} aria-hidden="true" />{tier}</span>;
}

export function leagueRankDetail(rank?: LeagueRank) {
  const remaining = rank?.remainingGames ?? 3;
  if (remaining > 0) return `${remaining} more verified ${remaining === 1 ? "game" : "games"} to qualify.`;
  if (rank?.nextTier) return `${rank.pointsToNext} points to ${rank.nextTier}.`;
  return rank?.tier === "Diamond" ? "Highest league tier reached." : "This account is not eligible for league placement.";
}
