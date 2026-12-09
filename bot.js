
import client, { auth } from "./client.js";
import { premiumEnabled } from "./steam_news/VIPs.js";
import { scheduleChecks } from "./steam_news/watchers_schedulers.js";
import { postCommands } from "./botLists.js";

import "./utils/prototypes.js";

import initCommands from "@brylan/djs-commands";
import { applyTranslations } from "./localization/index.js";
import { ThreadChannel } from "discord.js";

if(!Object.hasOwn(ThreadChannel.prototype, "nsfw"))
{
	Object.defineProperty(ThreadChannel.prototype, "nsfw", {
		get: function() { return this.parent?.nsfw; },
	});
}

import { commandRegistrationError } from "./utils/error.js";

client.once("shardReady", async () => {
	initCommands(client, {
		debug: auth.debug,
		ownerServer: auth.adminServer,
		makeEnumsGlobal: true,
		middleware: applyTranslations,
	}).then((cmds) => console.log(cmds.size, "commands loaded"))
	.catch(commandRegistrationError)
	.then(postCommands);
});

client.once("clientReady", async () => {
	// VIPs schedule the checks once the entitlements are loaded
	if(!premiumEnabled)
		scheduleChecks();

	if(auth.topGG || auth.dbl)
		import("./botLists.js").then(({setup}) => setup());

	if(auth.debug instanceof Array)
	{
		import("./commands/owner/grant-entitlements.js")
		.then(({entitlements, setEntitlements}) => {
			const testitlements = Array.from(auth.debug, testitlement => {
				if(testitlement in entitlements)
					return entitlements[testitlement];
				else
				{
					console.warn("[debug] Unknown entitlement:", testitlement);
					return { bit: 0 };
				}
			});
			console.log(setEntitlements(auth.adminServer, testitlements));
		});
	}

	const guildCountCheck = setInterval(() => {
		const nGuilds = client.guilds.cache.size;
		if(nGuilds > 22000)
		{
			master.send(`Yo I got about ${nGuilds}servers now, get to hybrid sharding\nhttps://www.npmjs.com/package/discord-hybrid-sharding`);
			clearInterval(guildCountCheck);
		}
	}, 3600_000);
});
