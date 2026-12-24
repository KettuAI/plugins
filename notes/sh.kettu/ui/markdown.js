// Markdown made into HTML for reading a note. HTML in a note is shown as the text it is: what comes
// out is made of the elements written here and of escaped text alone.

const escaped = (text) => text.replace(/[&<>"]/g, (sign) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[sign])

const LINK_END = /\(\s*(?:<([^<>\n]*)>|((?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*))(?:\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?\s*\)/y
const RULE = /^ {0,3}(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/
const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^`]*)$/
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+|$)/
const DELIMITERS = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
export const TASK = /^(\s*(?:>\s?)*(?:[-*+]|\d{1,9}[.)])\s+\[)([ xX])(\](?:\s|$))/
/** Goes through the text with a task's line number, so that its box knows which line to change. */
const MARK = /\uE000(\d+)\uE001/

const at = (pattern, text, index) => {
  pattern.lastIndex = index
  return pattern.exec(text)
}

/** The end of a bracket that starts at `index`, past others inside. */
function closing(source, index) {
  for (let depth = 0, place = index; place < source.length; place += 1) {
    if (source[place] === '\\') place += 1
    else if (source[place] === '[') depth += 1
    else if (source[place] === ']' && (depth -= 1) === 0) return place
  }
  return -1
}

const link = (href, inner) => (/^(?:https?|mailto):/i.test(href) ? `<a href="${escaped(href)}">${inner}</a>` : inner)

function inline(source, depth = 0) {
  if (depth > 20) return escaped(source)
  let html = ''
  for (let index = 0; index < source.length; ) {
    const sign = source[index]
    const before = source[index - 1] ?? ' '
    let match = null
    if (sign === '\\' && (match = at(/\\([!-/:-@[-`{-~])/y, source, index))) html += escaped(match[1])
    else if (sign === '`' && (match = at(/(`+)(?!`)([^]*?[^`])\1(?!`)/y, source, index))) html += `<code>${escaped(match[2].replace(/\n/g, ' ').replace(/^ (.*[^ ].*) $/, '$1'))}</code>`
    else if (sign === '`' && (match = at(/`+/y, source, index))) html += match[0]
    else if (sign === '<' && (match = at(/<((?:https?|mailto):[^\s<>]+)>/y, source, index))) html += link(match[1], escaped(match[1]))
    else if (sign === '[' || (sign === '!' && source[index + 1] === '[')) {
      const start = sign === '!' ? index + 1 : index
      const end = closing(source, start)
      const to = end < 0 ? null : at(LINK_END, source, end + 1)
      if (to) {
        // The page has no network, so a picture is a link to it.
        const href = (to[1] ?? to[2]).replace(/\\([!-/:-@[-`{-~])/g, '$1')
        html += link(href, inline(source.slice(start + 1, end), depth + 1) || escaped(href))
        index = end + 1 + to[0].length
      } else {
        html += sign
        index += 1
      }
      continue
    } else if ((sign === '*' || (sign === '_' && !/[\p{L}\p{N}]/u.test(before))) && (match = at(sign === '*' ? /(\*{1,3})(?=[^\s*])([^]*?[^\s\\])\1(?!\*)/y : /(_{1,3})(?=[^\s_])([^]*?[^\s\\])\1(?![\p{L}\p{N}_])/uy, source, index))) {
      const inner = inline(match[2], depth + 1)
      html += [`<em>${inner}</em>`, `<strong>${inner}</strong>`, `<em><strong>${inner}</strong></em>`][match[1].length - 1]
    } else if (sign === '~' && (match = at(/~~(?=\S)([^]*?\S)~~/y, source, index))) html += `<del>${inline(match[1], depth + 1)}</del>`
    else if (sign === 'h' && !/[\w/]/.test(before) && (match = at(/https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]}*_]/y, source, index))) html += link(match[0], escaped(match[0]))
    // Who writes a note means the line breaks in it.
    else if (sign === '\n') html += '<br>'
    else html += escaped(sign)
    index += match ? match[0].length : 1
  }
  return html
}

/** The cells of a table's line; a bar in code parts none. */
function split(line) {
  const cells = ['']
  for (const [part] of line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').matchAll(/\\\||`[^`]*`|[^]/g)) {
    if (part === '|') cells.push('')
    else cells[cells.length - 1] += part === '\\|' ? '|' : part
  }
  return cells.map((cell) => cell.trim())
}

const isTable = (lines, index) => lines[index].includes('|') && index + 1 < lines.length && lines[index + 1].includes('-') && DELIMITERS.test(lines[index + 1]) && split(lines[index]).length === split(lines[index + 1]).length
function starts(lines, index) {
  const line = lines[index]
  const item = ITEM.exec(line)
  return HEADING.test(line) || FENCE.test(line) || RULE.test(line) || /^ {0,3}>/.test(line) || (item !== null && item[3] !== '') || isTable(lines, index)
}

/** @param {string[]} lines @param {number} [depth] @param {boolean} [tight] in a list without empty lines, where a text is no paragraph */
function blocks(lines, depth = 0, tight = false) {
  if (depth > 20) return escaped(lines.join('\n'))
  let html = ''
  for (let index = 0; index < lines.length; ) {
    const line = lines[index]
    let match = null
    if (line.trim() === '') index += 1
    else if (/^ {4}/.test(line)) {
      const code = []
      while (index < lines.length && (/^ {4}/.test(lines[index]) || lines[index].trim() === '')) code.push(lines[index++].slice(4))
      html += `<pre><code>${escaped(code.join('\n').trimEnd())}</code></pre>`
    } else if ((match = FENCE.exec(line))) {
      const [, indent, fence] = match
      const code = []
      const end = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`)
      for (index += 1; index < lines.length && !end.test(lines[index]); index += 1) code.push(lines[index].replace(new RegExp(`^ {0,${indent.length}}`), ''))
      index += 1
      html += `<pre><code>${escaped(code.join('\n'))}</code></pre>`
    } else if ((match = HEADING.exec(line))) {
      const [, { length: level }, title = ''] = match
      html += `<h${level}>${inline(title)}</h${level}>`
      index += 1
    } else if (RULE.test(line)) {
      html += '<hr>'
      index += 1
    } else if (/^ {0,3}>/.test(line)) {
      const quoted = []
      while (index < lines.length && (/^ {0,3}>/.test(lines[index]) || (lines[index].trim() !== '' && !starts(lines, index)))) quoted.push(lines[index++].replace(/^ {0,3}> ?/, ''))
      html += `<blockquote>${blocks(quoted, depth + 1)}</blockquote>`
    } else if (ITEM.test(line)) {
      const list = listAt(lines, index, depth)
      html += list.html
      index = list.next
    } else if (isTable(lines, index)) {
      const head = split(line)
      const row = (cells, tag) => `<tr>${head.map((_cell, column) => `<${tag}>${inline(cells[column] ?? '')}</${tag}>`).join('')}</tr>`
      html += `<div class="table"><table><thead>${row(head, 'th')}</thead><tbody>`
      for (index += 2; index < lines.length && lines[index].trim() !== '' && !(starts(lines, index) && !lines[index].includes('|')); index += 1) html += row(split(lines[index]), 'td')
      html += '</tbody></table></div>'
    } else {
      const paragraph = [line.trim()]
      for (index += 1; index < lines.length && lines[index].trim() !== '' && !starts(lines, index); index += 1) paragraph.push(lines[index].trim())
      const text = inline(paragraph.join('\n'))
      html += tight ? text : `<p>${text}</p>`
    }
  }
  return html
}

function listAt(lines, from, depth) {
  const first = /** @type {RegExpExecArray} */ (ITEM.exec(lines[from]))
  const kind = (item) => (/\d/.test(item[2]) ? item[2].at(-1) : item[2])
  /** @type {string[][]} */
  const items = []
  let index = from
  let loose = false
  while (index < lines.length) {
    const item = ITEM.exec(lines[index])
    if (!item || kind(item) !== kind(first) || RULE.test(lines[index])) break
    const space = item[3].length > 4 || item[3] === '' ? 1 : item[3].length
    const inside = item[1].length + item[2].length + space
    // Many write a list in a list two spaces in, whatever is before it.
    const least = Math.min(inside, item[1].length + 2)
    const content = [lines[index].slice(inside)]
    let empty = false
    for (index += 1; index < lines.length; index += 1) {
      const line = lines[index]
      if (line.trim() === '') {
        empty = true
        content.push('')
        continue
      }
      const indent = /^ */.exec(line)?.[0].length ?? 0
      if (indent >= least) content.push(line.slice(Math.min(indent, inside)))
      else if (!empty && !ITEM.test(line) && !starts(lines, index)) content.push(line.trimStart())
      else break
      if (empty && !ITEM.test(line.trimStart())) loose = true
      empty = false
    }
    items.push(content)
  }
  const ordered = /\d/.test(first[2])
  const start = ordered ? parseInt(first[2], 10) : 1
  const inner = items.map((content) => {
    const task = /^\[([ xX])\]\s*\uE000(\d+)\uE001/.exec(content[0])
    if (!task) return `<li>${blocks(content, depth + 1, !loose)}</li>`
    content[0] = content[0].slice(task[0].length).trimStart()
    const [own, ...rest] = content
    return `<li class="task"><label><input type="checkbox" data-line="${task[2]}"${task[1] === ' ' ? '' : ' checked'}><span>${inline(own)}</span></label>${blocks(rest, depth + 1, !loose)}</li>`
  })
  const tag = ordered ? 'ol' : 'ul'
  return { html: `<${tag}${start === 1 ? '' : ` start="${start}"`}>${inner.join('')}</${tag}>`, next: index }
}

/** @param {string} text */
export function markdown(text) {
  const lines = text
    .replace(/[\uE000\uE001]/g, '')
    .split('\n')
    .map((line, index) => line.replace(TASK, (_all, start, box, end) => `${start}${box}${end.trimEnd()} \uE000${index}\uE001`).replace(/^[ \t]+/, (space) => space.replace(/\t/g, '    ')))
  // One in code is no box: only its mark goes.
  return blocks(lines).replace(new RegExp(` ?${MARK.source}`, 'g'), ' ')
}

/** The text with the box of a line ticked or not. @param {string} text @param {number} line @param {boolean} done */
export function tick(text, line, done) {
  const lines = text.split('\n')
  if (lines[line] !== undefined) lines[line] = lines[line].replace(TASK, (_all, start, _box, end) => `${start}${done ? 'x' : ' '}${end}`)
  return lines.join('\n')
}
