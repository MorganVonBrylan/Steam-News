
import { checkForNews } from "../../steam_news/watchers_schedulers.js";

export const description = "Forces checking the news";
export function run(inter)
{
    checkForNews().then(n => inter.reply({ flags: "Ephemeral", content: `Sent ${n} news` }));
}
