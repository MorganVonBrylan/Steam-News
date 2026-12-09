
import { auth } from "../client.js";
const { baseWatcherLimit, topGG, premium } = auth;

export const WATCH_LIMIT = baseWatcherLimit ?? 25;
export const WATCH_VOTE_BONUS = topGG?.voteWatcherBonus ?? 25;
export const WATCH_PREMIUM_BONUS = premium?.bonus ?? 250;
