
import {
	query, queryPrices, querySteam, queryGroup,
	getBasicDetails,
	isNSFW,
	STEAM_APPID
} from "./api.js";
import { REQUIRED_PERMS, REQUIRED_THREAD_PERMS } from "../utils/embeds.js";

/** @import {Guild, GuildChannel, Message} from "discord.js" */
/** @import {Watcher, NewsWatcher, PriceWatcher, GroupWatcher} from "./db.js" */

/**
 * Check if the bot can send message to a channel.
 * @param {?Webhook|import("../utils/channels.js").GuildTextChannel} channel 
 * @returns {Promise<boolean>}
 */
async function canWriteIn(channel) {
	return channel instanceof Webhook
		|| channel?.permissionsFor(await channel.guild.members.fetchMe())
		.has(channel.isThread() ? REQUIRED_THREAD_PERMS : REQUIRED_PERMS);
}

export * from "./db_api.js";

import { purgeApp, purgeGroup, updateLatest, updateLatestPost } from "./db_api.js";
import db, { stmts } from "./db.js";
import {
	getAppInfo, getGroupInfo,
	isWatched, getWatchedApps, getWatchedPrices,
	isGroupWatched, getWatchedGroups,
	purgeChannel,
} from "./db_api.js";

import { WATCH_LIMIT, WATCH_VOTE_BONUS } from "./limits.js";
import { premiumGuilds, chameleonGuilds } from "./VIPs.js";
import { Webhook } from "../commands/premium/chameleon/~webhook.js";

import { client, sendToMaster } from "../bot.js";
const { channels, guilds: { cache: guilds } } = client;


const CHECK_INTERVAL = 3600_000;

function logQueryError(message, httpStatus)
{
	if(httpStatus[0] !== "5")
		console.error(new Date(), `${message}: ${httpStatus}`);
}

/**
 * Purge a channel from the database if trying to send in it ended in a 404 error.
 * @param {Error} error The Error received when trying to send news/prices.
 * @returns {boolean} true if the error was handled, false if it wasn't a 404
 */
function handleDeletedChannel({status, url})
{
    if(status !== 404)
        return;
    const channelId = url.substring(url.lastIndexOf("/")+1);
    purgeChannel(channelId);
	return true;
}

/**
 * If trying to post to a webhook ended with a 4** error, purge it from the database and try sending the news again to the channel.
 * @param {Error} err The Error received when trying to send news/prices.
 * @param {Webhook} webhook The webhook object
 * @param {Watcher} watcher The watcher info
 * @param {(watcher:Watcher)=>*} sendNews The sendNews function, to try again with the channel
 * @returns true if the error was handled, false if it wasn't a 4xx
 */
function handleDeletedWebhook(err, {webhookPurged}, watcher, sendNews)
{
	if(webhookPurged)
	{
		watcher.webhook = null;
		sendNews(watcher);
		return true;
	}
	if(err.status === 400 && !err.bodyUsed)
	{
		err.body.then(body => {
			err.body = body;
			error(err);
		});
		return true;
	}
	return false;
}


import toEmbed, { postEmbed, price as toPriceEmbed } from "./toEmbed.function.js";
import localesFile from "../localization/locales.js";
const { steamLanguages } = localesFile;


/**
 * SELECT substr(appid, 1, 1), COUNT(DISTINCT appid)
 * FROM Watchers
 * GROUP BY substr(appid, 1, 1);
 * Stats on 2026-11-13:
 * 1	575
 * 2	633
 * 3,4	347+163 = 510
 * 5..9	73+47+37+47+45 = 249
 */
export const ranges = ["= '1'", "= '2'", "IN ('3', '4')", ">= '5'"];
const newsRanges = ranges.map(range => {
	const stmt = db.prepare(`SELECT DISTINCT appid FROM Watchers
		WHERE substr(appid, 1, 1) ${range}`).pluck();
	return stmt.all.bind(stmt);
});

let longestTime = 300;
let newsSchedule, pricesSchedule, postsSchedule;
export function scheduleChecks() {
	newsSchedule?.forEach(clearInterval);
	const { length: nRanges } = newsRanges;
	const newsCheckInterval = CHECK_INTERVAL * 0.6 / (nRanges - 1);
	checkPrices().then(() => {
		newsSchedule = newsRanges.map((_, i) => 
			setTimeout(checkForNews, newsCheckInterval * i, i, true));
	});

	clearInterval(pricesSchedule);
	pricesSchedule = setTimeout(checkPrices, newsCheckInterval * nRanges, true);

	clearInterval(postsSchedule);
	postsSchedule = setTimeout(checkForPosts, newsCheckInterval * (nRanges+1), true);

checkForPosts()
}

function timestamp(rssDate) {
	return new Date(rssDate).getTime() / 1000;
}

/**
 * Make news embeds and order them in ascending chronological order.
 * @param {typeof toEmbed|typeof postEmbed} toEmbed A function that maps a post to an embed.
 * @param {import("./api.js").NewsItem[]} news The news items in descending chronological order (as returned by the API)
 * @param  {string} language The language 
 * @returns The news embeds
 */
function toEmbeds(toEmbed, news, language) {
	return Promise.all(news.reverse().map(item => toEmbed(item, language)));
}
const newsToEmbeds = toEmbeds.bind(null, toEmbed);
const postsToEmbeds = toEmbeds.bind(null, postEmbed);


/**
 * Filter out news
 * @param {?import("./db.js").Filter} filter The filter
 * @param {Awaited<ReturnType<toEmbeds>>} news The news to filter 
 */
function filterEmbeds(filter, news)
{
	if(!filter) return news;
	const [, line1, line2] = filter.split("\n");
	const required = line1[0] === "+" ? line1.substring(1).split(",") : null;
	const excluded = (required ? line2 : line1)?.substring(1).split(",");
	return news.filter(({title, description}) => {
		const termMatch = term => title.includes(term) || description.includes(term);
		return (!required || required.some(termMatch)) && !excluded?.some(termMatch);
	});
}

/**
 * @typedef {Awaited<ReturnType<toEmbed>>} Embed
 * @param {{serverToLang:{[id:string]:string}, toEmbeds:(news:Embed[],language:string)=>ReturnType<newsToEmbeds>, attempts:number, successes:number, filteredOut:number}} data The data for the current posting session.
 * @param {Embed[]} baseEmbeds The news embeds in the default language
 * @param {(lang:string)=>ReturnType<query>} query The query function bound to an appid
 */
function getSender(data, baseEmbeds, query)
{
	const { serverToLang, toEmbeds } = data;
	const nNews = baseEmbeds.length;
	const { footer: { iconURL } } = baseEmbeds[0];
	/** @type {{[language:string]: typeof baseEmbeds}} */
	const embeds = { english: baseEmbeds };
	const loggedErrors = new Set();

	/** @param {Watcher} watcher */
	return function sendNews(watcher) {
		const { guildId, channelId, roleId } = watcher;
		return (
		watcher.webhook && chameleonGuilds.has(guildId)
		? Promise.resolve(new Webhook(watcher.webhook, channelId))
		: channels.fetch(channelId)
	).then(async channel => {
		if(channel.locked)
			return purgeChannel(channelId);

		data.attempts++;
		if(!await canWriteIn(channel))
			return;

		const lang = serverToLang[guildId]
			|| steamLanguages[guilds.get(guildId)?.preferredLocale]
			|| "english";
		if(!Object.hasOwn(embeds, lang))
		{
			const { appid, newsitems, error: err } = await query(lang);
			if(err)
			{
				logQueryError(`Failed to get ${lang} news for app ${appid}`, err);
				embeds[lang] = embeds.english;
			}
			else
			{
				newsitems.length = nNews;
				const trEmbeds = await toEmbeds(newsitems, lang);
				if(iconURL) for(const embed of trEmbeds)
					embed.footer.iconURL = iconURL;
				
				embeds[lang] = trEmbeds;
			}
		}

		const { filter } = watcher;
		const newsToSend = filter?.startsWith("premium") && !premiumGuilds.has(guildId)
			? embeds[lang]
			: filterEmbeds(filter, embeds[lang]);
		if(!newsToSend.length)
			data.attempts--;
		
		return Promise.allSettled(newsToSend.map(embed => {
			return channel.send(roleId
				? { content: roleId === guildId ? "@everyone" : `<@&${roleId}>`, embeds: [embed] }
				: { embeds: [embed] },
				true,
			).then(embed.yt ? () => channel.send(embed.yt) : Function.noop)
			.then(() => data.successes++)
			.catch(err => {
				if(err.status === 403)
				{
					err.isWebhook = channel instanceof Webhook;
					error(err);
				}
				else if((channel instanceof Webhook
					? !handleDeletedWebhook(err, channel, watcher, sendNews)
					: !handleDeletedChannel(err))
					&& !loggedErrors.has(err.message))
				{
					loggedErrors.add(err.message);
					const { appid, clanid } = embed;
					error(Object.assign(err, { embeds, appid, clanid, targetLang: lang }));
				}
			});
		}));
	})
	.catch(handleDeletedChannel)};
}


/**
 * Triggers news watchers.
 * @param {number} range Index of the range of appids to check (see exported 'ranges').
 * @param {boolean} reschedule Whether to schedule the next check.
 * @returns {Promise<number>} The number of news sent.
 */
export async function checkForNews(range, reschedule = false)
{
	if(reschedule)
		newsSchedule[range] = setTimeout(checkForNews, CHECK_INTERVAL, range, reschedule);

	console.info(new Date(), "Checking news range", ranges[range]);
	const start = Date.now();
	const serverToLang = Object.create(null);
	for(const { id, lang } of stmts.getAllLocales(false))
		serverToLang[id] = steamLanguages[lang];

	const data = {
		serverToLang,
		toEmbeds: newsToEmbeds,
		attempts: 0, successes: 0, filteredOut: 0,
	};
	let total = 0;
	const promises = [];

	if(range === newsRanges.length - 1)
	{
		querySteam().then(async ({newsitems, error: err}) => {
			if(err)
				return logQueryError("Failed to get news for Steam", err);

			const { latest } = getAppInfo(STEAM_APPID);
			const news = [];
			for(const newsitem of newsitems)
			{
				if(timestamp(newsitem.date) <= latest)
					break;

				news.push(newsitem);
				if(!latest) break;
			}

			if(!news.length)
				return;

			const steamWatchers = stmts.getSteamWatchers();
			if(!steamWatchers.length)
				return;

			total += news.length;
			const [{date: latestDate}] = news;
			const baseEmbeds = await newsToEmbeds(news);
			promises.push(...steamWatchers.map(getSender(data, baseEmbeds, querySteam)));
			updateLatest({ appid: STEAM_APPID, latest: timestamp(latestDate) });
		});
	}

	for(const appid of newsRanges[range]())
	{
		const queryNews = query.bind(null, appid);
		const { newsitems, error: err } = await queryNews();
		if(err)
		{
			logQueryError(`Failed to get news of app ${appid}`, err);
			if(err.startsWith("404"))
				purgeApp(appid);
			continue;
		}

		const { latest } = getAppInfo(appid);
		const news = [];
		for(const newsitem of newsitems)
		{
			if(timestamp(newsitem.date) <= latest)
				break;

			news.push(newsitem);
			if(!latest) break;
		}

		if(!news.length)
			continue;

		total += news.length;
		const [{date: latestDate}] = news;
		const baseEmbeds = await newsToEmbeds(news);

		const watchers = stmts.getWatchers(appid)
			.filter(({premium, guildId}) => !premium || premiumGuilds.has(guildId));
		promises.push(...watchers.map(getSender(data, baseEmbeds, queryNews)));

		updateLatest({ appid, latest: timestamp(latestDate) });
	};

	const time = ~~((Date.now() - start) / 1000);
	if(time - longestTime > 60)
	{
		const mn = ~~(time / 60);
		const s = time % 60;
		sendToMaster(`checkNews took ${mn}:${s < 10 ? `0${s}` : s} (range ${ranges[range]})`);
		longestTime = time;
	}

	if(promises.length)
		Promise.allSettled(promises).then(() => console.info(new Date(), "Successfully sent", data.successes, "/", data.attempts));

	return total;
}


/**
 * Triggers all price watchers.
 * @param {boolean} reschedule Whether to schedule the next check.
 * @returns {Promise<number>} The number of price updates sent.
 */
export async function checkPrices(reschedule = false)
{
	if(reschedule)
		pricesSchedule = setTimeout(checkPrices, CHECK_INTERVAL, reschedule);

	console.info(new Date(), "Checking prices");
	const watchedPrices = Object.create(null);
	for(const appDetails of stmts.findWatchedPrices())
		watchedPrices[appDetails.appid] = appDetails;

	const appsWithUpdatedPrices = await updatePriceDatabase(watchedPrices);

	const newPricesByCC = new Map();
	for(const appid of appsWithUpdatedPrices)
	{
		for(const {channelId, webhook, cc} of stmts.getPriceWatchers(appid))
		{
			const sender = webhook
				? new Webhook(webhook, channelId)
				: await channels.fetch(channelId).catch(handleDeletedChannel)
			
			if(typeof sender !== "object")
				continue;

			if(!newPricesByCC.has(cc))
				newPricesByCC.set(cc, new Map());

			const appsForThisCC = newPricesByCC.get(cc);
			const appWatchers = appsForThisCC.get(appid);
			if(appWatchers)
				appWatchers.push(sender);
			else
				appsForThisCC.set(appid, [sender]);
		}
	}

	for(const [cc, appsForThisCC] of newPricesByCC)
	{
		const appDetails = await queryPrices([...appsForThisCC.keys()], cc);
		for(const [appid, price] of Object.entries(appDetails))
		{
			if(!price) continue; // Sometimes the API call just... fails

			price.cc = cc;
			const { name, nsfw } = watchedPrices[appid];
			const embed = { embeds: [await toPriceEmbed(appid, name, price)] };
			for(const sender of appsForThisCC.get(appid))
			{
				if(sender instanceof Webhook)
				{
					sender.send(embed).catch(err => handleDeletedWebhook(
						err, sender, {},
						() => channels.fetch(sender.channelId)
							.then(channel => postToChannel(channel, embed, nsfw),
							handleDeletedChannel),
					));
				}
				else
					postToChannel(sender, embed, nsfw);
			}
		}
	}
}

async function updatePriceDatabase(watchedPrices)
{
	const appsWithUpdatedPrices = [];
	const priceData = await queryPrices(Object.keys(watchedPrices));
	for(const [appid, {final, discount_percent} = {}] of Object.entries(priceData))
	{
		if(!final) continue; // Sometimes the API call just... fails

		const lastKnownPrice = watchedPrices[appid].lastPrice;
		if(final === lastKnownPrice)
			continue;

		stmts.updateLastPrice({appid, lastPrice: final});
		if(lastKnownPrice === null || final < watchedPrices[appid] || discount_percent)
			appsWithUpdatedPrices.push(appid);
	}
	return appsWithUpdatedPrices;
}


const { findWatchedGroups } = stmts;
/**
 * Triggers all group watchers.
 * @param {boolean} reschedule Whether to schedule the next check.
 * @returns {Promise<number>} The number of news sent.
 */
async function checkForPosts(reschedule)
{
	if(reschedule)
		postsSchedule = setTimeout(checkForPosts, CHECK_INTERVAL, reschedule);

	console.info(new Date(), "Checking posts");
	const start = Date.now();
	const serverToLang = Object.create(null);
	for(const { id, lang } of stmts.getAllLocales(false))
		serverToLang[id] = steamLanguages[lang];

	const data = {
		serverToLang,
		toEmbeds: postsToEmbeds,
		attempts: 0, successes: 0,
	};
	let total = 0;
	const promises = [];
	for(const { clanid, latest } of findWatchedGroups())
	{
		const queryPosts = queryGroup.bind(null, clanid);
		const { newsitems, error: err } = await queryPosts();
		if(err)
		{
			logQueryError(`Failed to get news of group ${clanid}`, err);
			if(err.startsWith("404"))
				purgeGroup(clanid);
			continue;
		}

		const posts = [];
		for(const post of newsitems)
		{
			if(post.posttime <= latest)
				break;

			posts.push(post);
			if(!latest) break;
		}
		
		if(!posts.length)
			continue;

		total += posts.length;
		const [{posttime: latestDate}] = posts;
		const baseEmbeds = await postsToEmbeds(posts);

		const watchers = stmts.getGroupWatchers(clanid)
			.filter(({premium, guildId}) => !premium || premiumGuilds.has(guildId));
		promises.push(...watchers.map(getSender(data, baseEmbeds, queryPosts)));

		updateLatestPost({ clanid, latest: latestDate });
	};

	const time = ~~((Date.now() - start) / 1000);
	if(time - longestTime > 60)
	{
		const mn = ~~(time / 60);
		const s = time % 60;
		sendToMaster(`checkPosts took ${mn}:${s < 10 ? `0${s}` : s}`);
		longestTime = time;
	}

	if(promises.length)
		Promise.allSettled(promises).then(() => console.info(new Date(), "Successfully posted", data.successes, "/", data.attempts));

	return total;
}


/**
 * Send a message to a provided channel. Checks for permissions and nsfw status beforehand.
 * @param {import("../utils/channels.js").GuildTextChannel} channel 
 * @param {string|import("discord.js").MessageCreateOptions} message Message data
 * @param {boolean} nsfw Whether the message is NSFW
 * @returns {Promise<?Message>} The message, or undefined the permissions are missing or the message is NSFW but the channel isn't.
 */
async function postToChannel(channel, message, nsfw)
{
	return await canWriteIn(channel) && (!nsfw || channel.nsfw)
		? channel.send(message)
		: null;
}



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
details.type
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