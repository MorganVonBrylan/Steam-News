
import { REQUIRED_PERMS, REQUIRED_THREAD_PERMS } from "./embeds.js";
import { Webhook } from "../commands/premium/chameleon/~webhook.js";
/** @import { BaseGuildTextChannel, AnyThreadChannel, GuildTextThreadManager } from "discord.js" */

/**
 * Get's a channel's thread or a thread's siblings
 * @param {BaseGuildTextChannel|AnyThreadChannel} channel The channel
 * @returns The threads ids
 */
export async function fetchThreads(channel)
{
	if(channel.isThread())
		channel = channel.parent || await channel.guild.channels.fetch(channel.parentId);

	// Fetching archived threads required the permission to read message history,
	// which SteamNews doesn't have by default
	// and doesn't need outside of this specific situation.
	/** @type {Awaited<ReturnType<GuildTextThreadManager['fetchActive']>>} */
	const { threads } = await channel.threads.fetchActive(false);
	return Array.from(threads.keys());
}

/**
 * Check if the bot can send message to a channel.
 * @param {?Webhook|BaseGuildTextChannel} channel 
 * @returns {Promise<boolean>}
 */
export async function canWriteIn(channel)
{
	return channel instanceof Webhook
		|| channel?.permissionsFor(await channel.guild.members.fetchMe())
		.has(channel.isThread() ? REQUIRED_THREAD_PERMS : REQUIRED_PERMS);
}