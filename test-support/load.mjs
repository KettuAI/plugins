import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadPlugin } from './plugin-api/testing.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Loads a plugin of this repository, by its folder's name, into the plugin API's test harness. */
export const load = (name, options) => loadPlugin(path.join(ROOT, name), options)
