// What the user looks for.

/** @typedef {{ test(text: string): boolean, marks: RegExp | null, wrong?: boolean }} Search */

const escaped = (/** @type {string} */ text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')

/**
 * @param {string} query
 * @param {'phrase' | 'words' | 'pattern'} how One phrase; or words that are all there, `"one phrase"` and `-word` for what is not; or a regular expression.
 * @returns {Search}
 */
export function searchFor(query, how) {
  const all = { test: () => true, marks: null }
  if (!query.trim()) return all
  if (how === 'pattern') {
    try {
      const expression = new RegExp(query, 'im')
      return { test: (text) => expression.test(text), marks: new RegExp(query, 'gi') }
    } catch {
      return { ...all, wrong: true }
    }
  }
  const wanted = []
  const unwanted = []
  if (how === 'phrase') wanted.push(query.trim().toLowerCase())
  else {
    for (const [, minus, phrase, word] of query.matchAll(/(-?)(?:"([^"]+)"?|([^\s"]+))/g)) {
      const part = (phrase ?? word).toLowerCase()
      if (minus) unwanted.push(part)
      else wanted.push(part)
    }
  }
  return {
    test: (text) => {
      const small = text.toLowerCase()
      return wanted.every((part) => small.includes(part)) && !unwanted.some((part) => small.includes(part))
    },
    marks: wanted.length ? new RegExp(wanted.map(escaped).join('|'), 'gi') : null,
  }
}

/** The text in pieces, those that match with `true`. @param {string} text @param {RegExp | null} marks @returns {[string, boolean][]} */
export function split(text, marks) {
  if (!marks || !text) return [[text, false]]
  /** @type {[string, boolean][]} */
  const pieces = []
  let from = 0
  let count = 0
  for (const match of text.matchAll(marks)) {
    if (!match[0]) continue
    if ((count += 1) > 200) break
    if (match.index > from) pieces.push([text.slice(from, match.index), false])
    pieces.push([match[0], true])
    from = match.index + match[0].length
  }
  if (from < text.length) pieces.push([text.slice(from), false])
  return pieces
}
