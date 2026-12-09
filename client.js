
import "./utils/prototypes.js";
import "./utils/error.js";
import authFile from "./auth.json" with { type: "json" };
/**
 * @type {{
 *  token: string, master:string, adminServer:string,
 *  steamGridDB?: string,
 *  webhookPort?: number,
 *  topGG?: { voteWatcherBonus?:number, webhook?: { endpoint?:string, secret:string } },
 *  dbl?: { voteFilterBonus?:number, uri:string, webhooj?: { endpoint?:string, secret:string } },
 *  baseWatcherLimit?:number,
 *  backups?: false|"daily"|"weekly",
 *  logLevel?: "log"|"warn"|"error"|"silent",
 *  debug?: boolean|("Watchers"|"Chameleon")[],
 * 	premium?: {bonus?:boolean, [skuId:string]:string}
 *  donate?: string,
 * }}
 */
export const auth = authFile;

process.env.BACKUP_SCHEDULE ??= auth.backups ?? "weekly";
if(auth.debug)
{
	process.env.DEBUG = true;
	auth.logLevel = "verbose";
}
else switch(auth.logLevel ??= "log") {
	case "silent": console.error = Function.noop;
	case "error": console.warn = Function.noop;
	case "warn": console.log = Function.noop;
	case "log": console.info = Function.noop;
}

import { cacheLimits } from "./saveMyRAM.js";
import {
	Client,
	GatewayIntentBits, Partials,
	ActivityType,
	ThreadChannel,
} from "discord.js";

export const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
	],
	partials: [
		Partials.Channel, // for DMs
		Partials.User, Partials.GuildMember, Partials.ThreadMember, // for performance
	],
	makeCache: cacheLimits,
	presence: { activities: [{
		type: ActivityType.Listening, name: "/watch",
	}]},
	shards: "auto",
});
export default client;
export var master;
export var myself;

export const clientLoggedIn = new Promise(r => client.once("shardReady", () => r(client)));


if(!Object.hasOwn(ThreadChannel.prototype, "nsfw"))
{
	Object.defineProperty(ThreadChannel.prototype, "nsfw", {
		get: function() { return this.parent?.nsfw; },
	});
}


client.once("shardReady", () => myself = client.user);
client.on("clientReady", async () => {
	console.log(`Running as ${client.user.tag}!`);
	const { members } = await client.guilds.fetch(auth.adminServer);
	master = (await members.fetch(auth.master)).user;
});

export async function sendToMaster(msg, onError = error)
{
	if(!client.readyAt)
		client.once("clientReady", () => client.users.fetch(auth.master)
		.then(master => master.send(msg))
		.catch(onError));
	else
	{
		if(!master)
			master = await client.users.fetch(auth.master);
		master.send(msg).catch(onError);
	}
}


import { readdirSync } from "node:fs";
for(const file of readdirSync(`${import.meta.dirname}/events`))
{
	const { default: handler } = await import(`./events/${file}`);
	client.on(file.slice(0, -3), handler);
}

import { handleInteraction as handleComponentInteraction } from "./utils/components.js";
client.on("interactionCreate", handleComponentInteraction);

client.on("shardReady", id => {
	console.log(`Shard ${id} online!`);
});
client.on("shardError", (err, id) => {
	err.shardId = id;
	error(err);
});
client.on("shardDisconnect", (_, id) => {
	console.warn(`Shard ${id} dead.`);
});


client.login(auth.token);
