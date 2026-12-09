
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const cache = new Map();

/**
 * @template T
 * Import a JSON file like require, except relative paths are relative to the working directory instead of the current file.
 * @param {string} path The .json file's path
 * @param {T} defaultValue The default value to use in case the file doesn't exist. If left undefined, the function will throw instead.
 * @returns {T} The parsed JSON file
 */
export default function importJSON(path, defaultValue)
{
	path = resolve(path);
	if(cache.has(path))
		return cache.get(path);

	let value;
	if(existsSync(path))
	{
		value = JSON.parse(readFileSync(path), (_, value) => {
			if(value?.constructor === Object)
				value.__proto__ = null;
			return value;
		});
	}
	else
	{
		if(defaultValue !== undefined)
			value = defaultValue;
		else
			throw new Error(`The file '${path}' does not exist.`);
	}

	cache.set(path, value);
	return value;
}
