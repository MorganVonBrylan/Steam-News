
import auth from "../auth.json" with { type: "json" };
import { parseStringPromise as parseXML } from "xml2js";

const STEAM_BASE_URL = "https://steamcommunity.com/";
const STORE_BASE_URL = "https://store.steampowered.com/";
// Example: view-source:https://store.steampowered.com/feeds/news/app/593110?l=japanese
const NEWS_URL = `${STORE_BASE_URL}feeds/news/app/`;
// Steam Store API unofficial doc: https://wiki.teamfortress.com/wiki/User:RJackson/StorefrontAPI
const BASE_DETAILS_URL = `${STORE_BASE_URL}api/appdetails?appids=`;
const BASE_PRICE_URL = `${STORE_BASE_URL}api/appdetails?filters=price_overview&appids=`;
const BASE_SEARCH_URL = `${STORE_BASE_URL}api/storesearch/?l=english`;

// Possible alternate source (RSS): https://store.steampowered.com/feeds/news/group/:gid/?l=lang
const GROUP_POST_URL = `${STORE_BASE_URL}events/ajaxgetpartnereventspageable/?clan_accountid=`;

export const STEAM_APPID = 593110;
export const STEAM_NAME = "Steam News Hub";
export const STEAM_ICON = "https://steamcdn-a.akamaihd.net/steamcommunity/public/images/apps/593110/403da5dab6ce5ea2882dc5b7636d7c4dbb73c81a.jpg";


/**
 * @typedef {`https://shared.akamai.steamstatic.com/${string}`} SteamImage
 * @typedef {{minimum:string, recommended?:string}} Requirements
 * @typedef {{header_image:SteamImage, capsule_image:SteamImage, capsule_imagev5:SteamImage}} AppImages
 * @typedef {AppImages & {type:"game"|"dlc"|"hardware", name:string, steam_appid:number, required_age:number, is_free:boolean, controller_support?:"full", dlc?:number[], fullgame?:{appid:`${number}`,name:string}, detailed_description:string, about_the_game:string, short_description:string, supported_languages:string, website?:string, pc_requirements:Requirements, mac_requirements:Requirements, linux_requirements:Requirements, legal_notice?:string}} BasicDetails
 * @typedef {{currency:string, initial:number, final:number}} Price
 * @typedef {Price & {initial_formatted:string, discount_percent:number, final_formatted:string}} PriceOverview
 * @typedef {{windows:boolean,linux:boolean,mac:boolean}} Platforms
 * @typedef {{id:number|`${number}`, description:string}} Category
 * @typedef {{icon:string, path:SteamImage, localized_name:string, archived:0|1, hidden:0|1}} Achievement
 * @typedef {{ids:number[], notes:?string}} ContentDescriptors
 * @typedef {BasicDetails & { price_overview:PriceOverview, packages?:number[], package_groups:object[], developers?:string[], publishers:string[], demos?:{appid:number,description:string}, platforms:Platforms, metacritic?:{score:number,url:string}, categories?:Category[], genres?:Category[], screenshots?:{id:number,path_thumbnail:SteamImage,path_full:SteamImage}[], movies?:object[], recommendations?:{total:number}, achievements:{total:number,highlighted:Achievement[]}, release_date:{coming_soon:boolean,date:string}, content_descriptors:ContentDescriptors }} AppDetails
 */


export function timestamp(rssDate) {
	return new Date(rssDate).getTime() / 1000;
}


export class HTTPError extends Error {
	/** @param {Response} fetch response */
	constructor({url, status, statusText}) {
		super(`Query ended with code ${status}`);
		this.url = url;
		if(status === 500 && url.startsWith(BASE_PRICE_URL))
		{
			// yes, it *is* dumb that the server just crashes instead of just giving a 414
			this.status = 414;
			this.statusText = "Request URI too long";
		}
		else
		{
			this.status = status;
			this.statusText = statusText;
		}
	}
}

export class ApiError extends Error {}

/**
 * @typedef {{success:true,data:BasicDetails|AppDetails}} AppQueryData
 * 
 * Handle a Steam API query
 * @param {Response} res The fetch request response
 * @param {boolean} retry Whether to retry in case the request failed or its body isn't JSON
 * @returns {Promise<{[appid:number]: {success:false}|AppQueryData}>}
 */
function handleQuery(res, retry = true)
{
	if(res.ok && res.headers.get("Content-Type").startsWith("application/json"))
		return res.json();
	
	const { status, url } = res;
	if(retry && status !== 403 && status !== 404)
	{
		if(status < 500)
			res.text().then(body => {
				const err = new Error(`Got ${status} ${res.statusText} while querying ${url}`);
				error(Object.assign(err, {
					httpStatus: status,
					responseBody: body,
				}));
			});
		
		return fetch(url).then(res => handleQuery(res, false));
	}
	else if(res.ok)
		throw new Error("Query did not return JSON");
	else if(res.statusText !== "Service Unavailable" && status !== 504) // Gateway Timeout
		throw new HTTPError(res);
}


/**
 * Returns a link to open the Steam app that works in Discord.
 * @param {string} steamLink The steam:// link
 * @param {string} lang A 2-letter language code
 *
 * @returns {`[steam://${string}](https://${string})`} a Markdown link
 */
export function steamAppLink(steamLink, lang = "en")
{
	const text = steamLink.startsWith("steam://") ? steamLink : `steam://${steamLink}`;
	return `[${text}](https://brylan.fr/steam?s=${encodeURI(steamLink)}&l=${lang})`;
}


/**
 * Searches the Steam store for apps.
 * @param {string} terms The research terms.
 * @param {string} cc The country code, for price purposes (e.g. "FR", "UK", etc). Default: "US"
 *
 * @returns {Promise<{type:"app", name:string, id:number, price?:Price, tiny_image:SteamImage, metascore:""|`${number}`, platforms:Platforms, streamingvideo:boolean}[]>} The results (up to 10)
 */
export async function search(terms, cc = "US")
{
	const res = await fetch(`${BASE_SEARCH_URL}&term=${terms}&cc=${cc}`);
	const { items } = await res.json();
	return items;
}


// So far ISteamNews has no language arg and ignores the Accept-Language header :-(

/**
 * Queries the Steam API to get the latest news of an app.
 * @param {number} appid The id of the Steam app
 * @param {string} language (optional) a Steam API language (see https://partner.steamgames.com/doc/store/localization/languages).
 *
 * @typedef {{appid:string, eventId:string,url:string,title:string,thumbnail:?string,contents:string,date:string}} NewsItem
 * @returns {Promise<{appid:number,newsitems:NewsItem[]}|{appid:number,error:string,newsitems:undefined}>} The news, or an object with error. The date is in the format returned by .toUTCString()
 */
export async function query(appid, language)
{
	if(!appid) throw new TypeError("appid cannot be null");
	let url = NEWS_URL + appid;
	if(language) url += `?l=${language}`;

	const response = await fetch(url);
	if(!response.ok)
		return { appid, error: `${response.status} ${response.statusText}` };
	
	const { rss } = await response.text().then(parseXML);
	const items = rss.channel[0].item || [];

	return { appid, newsitems: items.map(item => ({
		appid,
		eventId: item.link[0].substring(item.link[0].lastIndexOf("/") + 1),
		url: item.link[0],
		title: item.title[0],
		thumbnail: item.enclosure?.[0].$.url,
		contents: item.description?.[0] || "",
		date: item.pubDate[0],
	}))};
}

/**
 * Queries the Steam API to get the latest Steam news.
 * @param {string} language (optional) a Steam API language (see https://partner.steamgames.com/doc/store/localization/languages).
 * @returns The news
 */
export const querySteam = query.bind(null, STEAM_APPID);


/**
 * Helper function to know if an appid is valid or not.
 * @param {number} appid The app's id.
 */
export async function exists(appid)
{
	const appnews = await fetch(NEWS_URL+appid, {method: "HEAD"});
	return appnews.ok;
}


const PRICE_BULK_LIMIT = 230;
/**
 * Queries prices for one or more apps.
 * @param {number|number[]} appids The app id(s)
 * @param {string} cc The country code for the price (e.g. "FR", "UK", etc). Default: "US"
 * 
 * @returns {Promise<{[appid:string]:?PriceOverview}>} A promise resolving to a dictionary of appid => price_overview pairs.
 */
export async function queryPrices(appids, cc = "US")
{
	if(appids instanceof Array)
	{
		const groups = [];
		for(let i = 0 ; i < appids.length ; i += PRICE_BULK_LIMIT)
			groups.push(appids.slice(i, i + PRICE_BULK_LIMIT).join(","));
		appids = groups;
	}
	else
		appids = [appids];

	const prices = {};
	for(const group of appids)
	{
		const data = await fetch(`${BASE_PRICE_URL}${group}&cc=${cc}`).then(handleQuery);
		for(const appid in data)
			if(data[appid].success)
				prices[appid] = data[appid].data?.price_overview;
	}
	return prices;
}


/**
 * Returns details about an app.
 * @param {number} appid The app's id.
 * @param {string} lang (optional) The language to get the details in. Default: en
 * @param {string} cc (optional) The country to get the details for. Mostly for prices. Default: US
 * @returns {Promise<?AppDetails>} The app's details, or null if it doesn't exist.
 * @see https://wiki.teamfortress.com/wiki/User:RJackson/StorefrontAPI#Result_data_3
 */
export async function getDetails(appid, lang = "en", cc = "US")
{
	const res = await fetch(`${BASE_DETAILS_URL}${appid}&cc=${cc}`, {
		headers: {
			"Accept-Language": lang === "en" ? "en" : `${lang}, en`,
		},
	}).then(handleQuery);
	cacheBanners(res);
	const { [appid]: details } = res;
	if(!details)
		throw new ApiError("appid absent from results");
	return details.success ? details.data : null;
}


/** @typedef {Exclude<keyof AppDetails, keyof BasicDetails>} Filter */
// Credits to Retro https://retrouser955.is-a.dev/ for these
/** @template {Filter} F @typedef {Pick<AppDetails, F>} FilterResult<F> */
/** @template {string} T @typedef {T extends `${infer Head},${infer Tail}` ? Head | Split<Tail> : T} Split<T> Turns a string of comma-separated keywords into a union type */
/**
 * @template {string} Parts
 * Compared to {@link getDetails}, things like the price, genre/categories, publisher/developer, release date and ratings will be missing.
 * @param {number} appid The app's id.
 * @param {Parts} additionalParts Part of the respons to add on top of the basic ones, either separated by commas or as an array.
 * @returns {Promise<FilterResult<Split<Parts>> & BasicDetails>} The app's basic details, or null if it doesn't exist.
 */
export async function getBasicDetails(appid, additionalParts = "")
{
	const res = await fetch(`${BASE_DETAILS_URL}${appid}&filters=basic,${additionalParts}`).then(handleQuery);
	cacheBanners(res);
	const { [appid]: details } = res;
	if(!details)
		throw new ApiError("appid absent from results");
	return details.success ? details.data : null;
}

/**
 * Checks if the given app is NSFW.
 * @param {{content_descriptors: ContentDescriptors}} appDetails The app's details.
 * @returns {boolean}
 */
export function isNSFW({ content_descriptors: {ids} })
{
	// 1 is nudity, 2 is violence, 5 is "generic adult content"
	// 3 and 4 are implicit and explicit sex, dunno which is which, don't care
	return ids.length && (ids.includes(1) || ids.includes(3) || ids.includes(4));
}


/** @type {{[appid:number]: AppImages}} */
const bannerCache = Object.create(null);
/** @param {{[appid:number]: AppQueryData}} details */
function cacheBanners(details)
{
	const { SMALL, MEDIUM, LARGE } = banner;
	for(const [appid, {success, data}] of Object.entries(details))
	{
		if(success)
		{
			const banners = {
				[SMALL]: data[SMALL],
				[MEDIUM]: data[MEDIUM],
				[LARGE]: data[LARGE],
			};
			bannerCache[appid] = banners;
		}
	}
}
/**
 * Get the banner for the provided app.
 * @param {number} appid The app's id
 * @param {string} size The banner's size. Defaults to banner.MEDIUM.
 * @returns {Promise<string>} The banner URL
 */
export async function banner(appid, size = banner.MEDIUM)
{
	const banners = bannerCache[appid] ??= await fetchBanner(appid) || Object.null;
	return banners[size];
}
Object.defineProperty(banner, "SMALL", {value: "capsule_imagev5"});
Object.defineProperty(banner, "MEDIUM", {value: "capsule_image"});
Object.defineProperty(banner, "LARGE", {value: "header_image"});

async function fetchBanner(appid)
{
	const res = await fetch(`${BASE_DETAILS_URL}${appid}&filters=basic`);
	if(res.ok)
	{
		cacheBanners(await res.json());
		return bannerCache[appid];
	}
}


// Docs: https://www.steamgriddb.com/api/v2
// This is an imperfect solution, as Steam Grid DB:
// 1) Does not have images for all games
// 2) Is not guaranteed to have the offical icon first or highest rated
// But it is (probably) better than nothing in the absence of an official API for game icons
const sgdbAuth = auth.steamGridDB ? `Bearer ${auth.steamGridDB}` : null;
function sgdb(path) {
	return fetch(`https://www.steamgriddb.com/api/v2/${path}`, { headers: { Authorization: sgdbAuth } });
}

const officialIconCache = Object.create(null);
officialIconCache[STEAM_APPID] = STEAM_ICON;
const sgdbCache = Object.create(null);
// I'd use https://steamcommunity.com/favicon.ico but Discord seems to hate .ico files
sgdbCache[STEAM_APPID] = "https://brylan.fr/bots/SteamNews/Steam.png";
/**
 * Return the official icon for the game, or if unavailable, one from Steam Grid DB.
 * @param {number} appid That app's id
 * @param {object} [options]
 * @param {boolean} [options.officialFirst] Defaults to true. Whether to first try to get the official icon a fallback to the SGDB one, or the other way around. The SGDB one are rarely quite like the official one, but they are higher-res.
 * @param {boolean} [options.defaultToBanner] Defaults to true. Whether to return the small banner or null in case Steam Grid DB does not have that game.
 * @return {Promise<?string>}
 */
export async function icon(appid, { officialFirst = true, defaultToBanner = true } = {})
{
	let icon = null;
	if(sgdbAuth || appid === STEAM_APPID)
	{
		const e = Function.noop;
		icon = officialFirst
			? (await getOfficialIcon(appid).catch(e) || await getUnofficialIcon(appid).catch(e))
			: (await getUnofficialIcon(appid).catch(e) || await getOfficialIcon(appid).catch(e));
	}

	if(defaultToBanner)
		icon ??= await banner(appid, banner.SMALL);

	return icon;
}

/**
 * Get the official icon for a game. These are low-res (32×32).
 * @param {number} appid The game's Steam id
 * @returns {Promise<?string>} The icon URL
 */
export async function getOfficialIcon(appid)
{
	if(appid in officialIconCache)
		return officialIconCache[appid];

	const idRes = await sgdb(`games/steam/${appid}`);
	if(!idRes.ok)
		return null;

	const { data: { id } } = await idRes.json();
	// it's a bit dirty but fundamentally we're not hitting their DB more than with the actual API
	const res = await fetch(`https://www.steamgriddb.com/api/public/game/${id}`, {
		headers: { Referer: `https://www.steamgriddb.com/game/${id}` },
	});
	if(!res.ok)
		return null;

	const { data } = await res.json();
	const iconId = data.platforms.steam.metadata.icon;
	const icon = `https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/${appid}/${iconId}.jpg`;
	return officialIconCache[appid] = icon;
}

/**
 * Get the SteamGridDB icon for a game. These are higher-res than official ones but might not actually look like the official logo.
 * @param {number} appid The game's Steam id
 * @returns {Promise<?string>} The icon URL
 */
export async function getUnofficialIcon(appid)
{
	if(appid in sgdbCache)
		return sgdbCache[appid];

	const res = await sgdb(`icons/steam/${appid}?styles=official&types=static`);
	if(!res.ok)
		return null;

	const { data } = await res.json();
	const { url, thumb = url } = data.reduce(
		(prevBest, current) => current.score > prevBest.score ? current : prevBest,
		{ score: -1 },
	);
	let icon;
	if(url === thumb)
		icon = url;
	else if(url.endsWith(".ico"))
		icon = thumb;
	else
	{
		const urlData = await fetch(url, { method: "HEAD" });
		const thumbData = await fetch(thumb, { method: "HEAD" });
		if(!thumbData.ok)
			icon = url;
		else if(!urlData.ok)
			icon = thumb;
		else
		{
			const urlSize = +urlData.headers.get("Content-Length");
			const thumbSize = +thumbData.headers.get("Content-Length");
			if(!urlSize)
				icon = thumb;
			else if(!thumbSize)
				icon = url;
			else
				icon = urlSize < thumbSize ? url : thumb;
		}
	}
	
	return sgdbCache[appid] = icon;
}




/**
 * Get a group's likely slug from its name.
 * @param {string} name The group's name
 * @returns a URL slug
 */
export function groupNameToSlug(name) {
	// We can skip the toLowerCase, vanity URLs are case-insensitive
	return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "") // remove diacritics
		.replaceAll(" ", "_").replaceAll(/[^\w-]/g, "");
}

/** @typedef {{clanid:number, group_name:string, member_count:number, vanity_url:string, is_curator:boolean, avatar_full_url:string, avatar_medium_url:string}} BasicGroupDetails */
/** @typedef {BasicGroupDetails & {description:string, curator_description?:string, curator_descs:{[steamLang:string]:string}, followers:number, weblink?:{url:string,title:string}}} GroupDetails */
/** @type {Map<number, GroupDetails>} */
const groupCache = new Map();

/**
 * Get a group's basic details. Compared to {@link getGroupDetails}, the description, follower count and curator details will be missing.
 * @param {number|string} nameOrId The group's name or id.
 * @returns {Promise<?BasicGroupDetails>} The group's basic info, or null if it doesn't exist.
 * @throws {Response} If the request failed for another reason than a 404
 */
export async function getBasicGroupDetails(nameOrId)
{
	const cached = groupCache.get(nameOrId);
	if(cached)
		return cached;

	const idType = typeof nameOrId === "string" ? "groups" : "gid";
	const urlId = idType === "groups" ? groupNameToSlug(nameOrId) : nameOrId;
	const res = await fetch(`${STEAM_BASE_URL}${idType}/${urlId}/ajaxgetvanityandclanid/`);
	if(res.status === 404)
		return null;
	if(!res.ok)
		throw res;

	const details = await res.json();
	details.clanid = details.clanAccountID;
	return details;
}

/**
 * Get details about a Steam group.
 * @param {number|string} nameOrId The group's name or id.
 * @param {string} lang A Steam language name, like "english" or "german".
 * @returns {Promise<?GroupDetails>} The group's details, or null if it doesn't exist.
 * @throws {Response} If the request failed for another reason than a 404
 */
export async function getGroupDetails(nameOrId, lang = "english")
{
	if(typeof nameOrId === "number")
	{
		const cached = await updateCachedGroup(nameOrId, lang);
		if(cached)
			return cached;
	}
	const details = await getBasicGroupDetails(nameOrId);
	if(details === null)
		return null;

	const { clanid: id } = details;
	const cached = await updateCachedGroup(id, lang);
	if(cached)
		return cached;

	details.curator_descs = Object.create(null);
	await Promise.allSettled([
		curatorDetails(id, lang).then(cDetails => { if(cDetails) {
			details.followers = cDetails.followers;
			if(details.is_curator)
			{
				details.weblink = cDetails.weblink;
				if(cDetails.tag_line_localized)
					details.curator_descs[lang] = cDetails.tag_line_localized;
			}
		}}),
		fetch(`${STEAM_BASE_URL}gid/${id}/memberslistxml/?xml=1`).then(async res => { if(res.ok) {
			const xml = await res.text();
			const desc = xml.match(/<summary><!\[CDATA\[(.+)\]\]><\/summary>/)?.[1];
			details.description = desc !== "No information given." ? desc : "";
		}})
	]);

	details.lastUpdate = Date.now();
	groupCache.set(id, details);
	return details;
}

/**
 * Retrieve a group from the cache, update its data if it's been a while, and returns it.
 * @param {number} id The group's id
 * @returns The group's data, or undefined if it wasn't cached.
 */
async function updateCachedGroup(id, lang)
{
	const cached = groupCache.get(id);
	if(!cached)
		return;
	
	if(Date.now() - cached.lastUpdate > 3600_000 || !(lang in cached.curator_descs))
	{
		const update = await curatorDetails(id, lang);
		cached.followers = update.followers;
		if(update.tag_line_localized)
			cached.curator_descs[lang] = update.tag_line_localized;
		cached.lastUpdate = Date.now();
	}
	return cached;
}

/** @typedef {{creator_clan_id:number, name:string, avatar_url_full_size:string, tag_line_localized:string, followers:number, weblink?:{url:string, title:string}}} CuratorDetails */
/**
 * Get a group's curator details
 * @param {number} id The group's id
 * @param {string} lang A Steam language name
 * @returns {Promise<CuratorDetails>}
 */
async function curatorDetails(id, lang)
{
	const res = await fetch(`${STORE_BASE_URL}curator/${id}/ajaxgetcreatorhomeinfo?l=${lang}`);
	if(res.ok)
		return res.json();
}


/** @typedef {{gid:string, clanid:string, headline:string, image?: string, posttime:number, updatetime:number, body:string, commentcount:number, voteupcount:number, votedowncount:number, tags:string[], language:number, additionalData:string|object}} GroupPost The body is BBCode, and the post/update times are UNIX timestamps in seconds. The language is an index (0 for English, 1 for French, 2 for German, etc) to use with the additionalData's localized arrays. The additionalData starts as a JSON string. */
/**
 * Fetch the latest posts of a Steam group.
 * @param {number} clanid The group's id
 * @param {string} lang A Steam language
 * @param {number} count The number of news to fetch. Maximum is 20, defaults to 3.
 * @returns {Promise<{clanid:number, newsitems:GroupPost[]}|{clanid:number, error:string, newsitems:undefined}>} The posts, or an object with error
 */
export async function queryGroup(clanid, lang = "english", count = 3)
{
	const res = await fetch(`${GROUP_POST_URL}${clanid}&l=${lang}&count=${count}`);
	if(!res.ok)
		return { clanid, error: `${res.status} ${res.statusText}` };

	const { events = [] } = await res.json();
	return { clanid, newsitems: events.map(event => {
		const { announcement_body, jsondata } = event;
		if(jsondata)
		{
			announcement_body.additionalData = jsondata;
			Object.defineProperty(announcement_body, "image", getGroupPostImage);
		}
		return announcement_body;
	})};
}


const getGroupPostImage = Object.freeze({
	configurable: true,
	enumerable: true,
	get() {
		if(typeof this.additionalData === "string")
			this.additionalData = JSON.parse(this.additionalData);

		const { language, additionalData: {
			localized_capsule_image = Object.null,
			localized_title_image = Object.null,
		}} = this;

		const image = localized_capsule_image[language]
			|| localized_capsule_image[0]
			|| localized_title_image[language]
			|| localized_title_image[0];

		Object.defineProperty(this, "image", {
			writable: true,
			value: image && `https://clan.fastly.steamstatic.com/images/${this.clanid}/${image}`,
		});
		return this.image;
	},
});



if(auth.debug && auth.enableMocks)
{
	const mocks = await import("./api_mocks.js");
	query = mocks.query;
	queryGroup = mocks.queryGroup;
}