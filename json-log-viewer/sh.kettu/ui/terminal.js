// The text a program wrote for a terminal: its colours, and lines it wrote over.

const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
/** The 256 colours: the eight and their bright ones, a cube, and greys. */
function colour(number) {
  if (number < 16) return { name: NAMES[number % 8] }
  if (number > 231) return { rgb: Array(3).fill(8 + (number - 232) * 10) }
  const step = (value) => (value === 0 ? 0 : 55 + value * 40)
  const place = number - 16
  return { rgb: [step(Math.floor(place / 36)), step(Math.floor(place / 6) % 6), step(place % 6)] }
}

/** What stands on the screen in the end, as when a progress bar was drawn again and again. */
export const settled = (text) =>
  text
    .replace(/\r+\n/g, '\n')
    .replace(/[^\n]*\r(?=[^\n])/g, '')
    .replace(/\r/g, '')
    .replace(/[^\n]\x08/g, '')

/** The text without its colours. @param {string} text */
export const plain = (text) => parts(text).map((part) => part.text).join('')

/** Parts of the text with their look. @param {string} text @returns {{ text: string, fg?: any, bg?: any, bold?: boolean, dim?: boolean, italic?: boolean, underline?: boolean }[]} */
export function parts(text) {
  const all = []
  let look = {}
  let from = 0
  const add = (piece) => {
    if (piece) all.push({ text: piece, ...look })
  }
  for (const match of text.matchAll(/\x1b(?:\[([\d;:]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\^_])/g)) {
    add(text.slice(from, match.index))
    from = match.index + match[0].length
    if (match[2] !== 'm') continue
    const codes = match[1].split(/[;:]/).map(Number)
    for (let at = 0; at < codes.length; at += 1) {
      const code = codes[at]
      if (code === 0) look = {}
      else if (code === 1) look = { ...look, bold: true }
      else if (code === 2) look = { ...look, dim: true }
      else if (code === 3) look = { ...look, italic: true }
      else if (code === 4) look = { ...look, underline: true }
      else if (code === 22) look = { ...look, bold: false, dim: false }
      else if (code === 23) look = { ...look, italic: false }
      else if (code === 24) look = { ...look, underline: false }
      else if (code === 39) look = { ...look, fg: undefined }
      else if (code === 49) look = { ...look, bg: undefined }
      else if (code === 38 || code === 48) {
        const value = codes[at + 1] === 5 ? colour(codes[at + 2] ?? 0) : codes[at + 1] === 2 ? { rgb: [0, 1, 2].map((part) => codes[at + 2 + part] ?? 0) } : undefined
        look = { ...look, [code === 38 ? 'fg' : 'bg']: value }
        at += codes[at + 1] === 5 ? 2 : 4
      } else if ((code >= 30 && code < 38) || (code >= 90 && code < 98)) look = { ...look, fg: { name: NAMES[code % 10] } }
      else if ((code >= 40 && code < 48) || (code >= 100 && code < 108)) look = { ...look, bg: { name: NAMES[code % 10] } }
    }
  }
  add(text.slice(from))
  return all
}
