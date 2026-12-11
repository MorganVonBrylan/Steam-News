
import {
	query, queryPrices, queryGroup,
	getBasicDetails,
	isNSFW,
	STEAM_APPID, timestamp,
} from "./api.js";
import { canWriteIn } from "../utils/channels.js";

/** @import {Guild, GuildChannel} from "discord.js" */
/** @import {NewsWatcher, PriceWatcher, GroupWatcher} from "./db.js" */


export * from "./db_api.js";

import { stmts } from "./db.js";
import {
	getGroupInfo,
	isWatched, getWatchedApps, getWatchedPrices,
	isGroupWatched, getWatchedGroups,
	updateLatest, updateLatestPost,
} from "./db_api.js";

import { WATCH_LIMIT, WATCH_VOTE_BONUS } from "./limits.js";
import { price as toPriceEmbed } from "./toEmbed.function.js";


/**
 * Adds a watcher for an app.
 * A server can only watch 25 apps at once (or 50 if the owner vote on Top.gg).
 * @param {number} appid The app's id.
 * @param {GuildChannel} channel The text-based channel to send the news to.
 * @param {string} roleId The id of the role to ping when posting news/price changes.
 * @param {boolean} price Whether to watch for price changes instead of news. Default: false
 * @param {number} LIMIT The maximum number of watchers this server is allowed to have
 *
 * @returns {Promise<int|PriceWatcher|NewsWatcher|false|null>} false if that app has no price, null if it's a price watch and the game is free, the old watcher data if the watcher existed and was updated, or the new number of watched apps if it was added.
 * @throws {TypeError} if either parameter is invalid
 * @throws {RangeError} if the server reached its LIMIT of apps
 */
export async function watch(appid, channel, roleId = null, price = false, LIMIT = WATCH_LIMIT)
{
	if(!channel?.isTextBased() || !channel.guildId)
		throw new TypeError("'channel' must be a text-based channel");

	const appnews = await query(appid);
	if(!appnews || appnews.error)
		throw new TypeError("'appid' is not a valid app id");

	const { guildId } = channel;
	const watchedApps = (price ? getWatchedPrices : getWatchedApps)(guildId);
	const watcher = watchedApps.find(w => w.appid === appid);
	if(watcher)
	{
		const stmt = stmts[price ? "updatePriceWatcher" : "updateWatcher"];
		stmt({ ...watcher, roleId, channelId: channel.id });
		return watcher;
	}
	
	if(watchedApps.length >= LIMIT)
		throw new RangeError(`This server reached its limit of ${LIMIT} watched ${price ? "prices" : "apps"}.`);

	// + because SQLite fails if you give it a boolean
	const premium = +(watchedApps.length >= WATCH_LIMIT+WATCH_VOTE_BONUS);

	const wasUnknown = !stmts.isAppKnown(appid);
	if(price || wasUnknown)
	{
		const details = await getBasicDetails(appid, "price_overview,content_descriptors");
		if(!details) throw new Error(`Failed to get details of app ${appid}`);

		let knownPrice = null;
		if(wasUnknown)
		{
			stmts.insertApp(appid, details.name,
				+isNSFW(details),
				timestamp(appnews.newsitems[0]?.date),
				knownPrice = details.is_free ? "free" : details.price_overview?.final,
			);
		}

		if(price)
		{
			const price = details.price_overview;
			if(!knownPrice)
				knownPrice = stmts.getPrice(appid);
			if(knownPrice === "free")
			{
				if(details.is_free)
					return null;
				else if(price)
					stmts.updateLastPrice({appid, lastPrice: price.final});
			}
			
			if(knownPrice === null || !price)
			{
				stmts.updateLastPrice({appid, lastPrice: price?.final});
				return false;
			}

			if(price?.discount_percent && await canWriteIn(channel))
			{
				const cc = price.cc = stmts.getCC(guildId) || "US";
				if(cc === "US")
				{
					channel.send({ embeds: [await toPriceEmbed(appid, details.name, price)] })
						.catch(Function.noop);
				}
				else
				{
					queryPrices(appid, cc)
						.then(prices => toPriceEmbed(appid, details.name, prices[appid]))
						.then(embed => channel.send({ embeds: [embed] }))
						.catch(Function.noop)
				}
			}
		}
	}

	stmts[price ? "watchPrice" : "watch"]({appid, guildId, channelId: channel.id, roleId, premium});
	return watchedApps.length + 1;
}


/**
 * Stops watching the given app in the given guild.
 * @param {number} appid The app's id.
 * @param {Guild} guild The guild or guild id.
 * @param {boolean} price Whether to unwatch for price changes instead of news. Default: false
 *
 * @returns {boolean} false if that guild was not watching that app, true otherwise.
 */
export function unwatch(appid, guild, price = false)
{
	const guildId = guild.id || guild;
	const success = stmts[price ? "unwatchPrice" : "unwatch"](appid, guildId).changes;
	if(!success)
		return false;

	if(!price && !isWatched(appid))
		updateLatest({ appid, latest: null });
	return true;
}

/**
 * @type {(params: {guildId:string, channelId:string, roleId:?string})=>boolean}
 * Set or update a Steam watcher.
 * @param params The watcher info
 * @returns Whether the watcher was sucessfully set/updated
 */
export const watchSteam = stmts.watchSteam;

/**
 * Stop watching the Steam News Hub in a given server.
 * @param {string} guildId The guild id
 */
export function unwatchSteam(guildId)
{
	stmts.unwatchSteam(guildId);
	if(!stmts.isSteamWatched())
		updateLatest({ appid: STEAM_APPID, latest: null });
}

/**
 * Get whether a guild is watching the Steam News Hub.
 * @param {string} guildId The guild id
 */
export const isWatchingSteam = guildId => !!stmts.isWatchingSteam(guildId);



/**
 * Adds a watcher for an app.
 * A server can only watch 25 apps at once (or 50 if the owner vote on Top.gg).
 * @param {import("./api.js").BasicGroupDetails} group The group's details.
 * @param {GuildChannel} channel The text-based channel to send the news to.
 * @param {string} roleId The id of the role to ping when posting news/price changes.
 *
 * @returns {Promise<int|GroupWatcher>} The old watcher data if the watcher existed and was updated, or the new number of watched groups if it was added.
 * @throws {TypeError} if either parameter is invalid
 * @throws {RangeError} if the server reached its LIMIT of apps
 */
export async function watchGroup(group, channel, roleId = null, LIMIT = WATCH_LIMIT)
{
	if(!channel?.isTextBased() || !channel.guildId)
		throw new TypeError("'channel' must be a text-based channel");

	const posts = await queryGroup(group.clanid, "english", 1);
	const { guildId } = channel;
	const watchedGroups = getWatchedGroups(guildId);
	const { clanid } = group;
	const watcher = watchedGroups.find(w => w.clanid === clanid);
	if(watcher)
	{
		stmts.updateGroupWatcher({ ...watcher, roleId, channelId: channel.id });
		return watcher;
	}
	
	if(watchedGroups.length >= LIMIT)
		throw new RangeError(`This server reached its limit of ${LIMIT} watched groups.`);

	// + because SQLite fails if you give it a boolean
	const premium = +(watchedGroups.length >= WATCH_LIMIT+WATCH_VOTE_BONUS);

	const { group_name, vanity_url } = group;
	const knownInfo = getGroupInfo(clanid);
	if(!knownInfo)
		stmts.insertGroup(clanid, group_name, vanity_url, posts.newsitems[0]?.posttime);
	else if(knownInfo.name !== group_name || knownInfo.vanity_url !== vanity_url)
		stmts.updateGroup(group);

	stmts.watchGroup({clanid, guildId, channelId: channel.id, roleId, premium});
	return watchedGroups.length + 1;
}


/**
 * Stops watching the given group in the given guild.
 * @param {number} clanid The group's id.
 * @param {Guild|string} guild The guild or guild id.
 *
 * @returns {boolean} false if that guild was not watching that app, true otherwise.
 */
export function unwatchGroup(clanid, guild)
{
	const success = stmts.unwatchGroup(clanid, guild.id || guild).changes;
	if(!success)
		return false;

	if(!isGroupWatched(clanid))
		updateLatestPost({ clanid, latest: null });
	return true;
}