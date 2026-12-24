// Markdown as notebooks write it, with formulas, made into HTML. HTML of the author's own goes
// through as it is, so what comes out has to go through clean.js before it is shown.

const escaped = (text) => text.replace(/[&<>"]/g, (sign) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[sign])
/** As notebooks name a heading in a link to it. */
const slug = (text) => text.replace(/[*_`]/g, '').trim().replace(/\s+/g, '-')

const FORMULA = /\$\$([^]+?)\$\$|\\\\\[([^]+?)\\\\\]|(\\begin\{([a-zA-Z]+\*?)\}[^]*?\\end\{\4\})|\\\\\(([^]+?)\\\\\)|\$((?:[^$\\\n]|\\[^]|\n(?!\s*\n))+?)\$/y
const TAG = /<\/?[a-zA-Z][\w:-]*(?:\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?\s*\/?>|<!--[^]*?-->/y
const LINK_END = /\(\s*(?:<([^<>\n]*)>|((?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*))(?:\s+(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'))?\s*\)/y
const BLOCK_TAG = /^ {0,3}<(?:!--|\/?(?:address|article|aside|blockquote|body|br|center|dd|details|div|dl|dt|figcaption|figure|font|footer|form|h[1-6]|head|header|hr|html|iframe|img|li|main|nav|ol|p|pre|script|section|style|summary|table|tbody|td|tfoot|th|thead|tr|ul|video)(?:[\s/>]|$))/i
const RULE = /^ {0,3}(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/
const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^`]*)$/
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+|$)/
const DELIMITERS = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
const REFERENCE = /^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+["'(](.*)["')])?\s*$/

const at = (pattern, text, index) => {
  pattern.lastIndex = index
  return pattern.exec(text)
}

/** @param {string} text @returns {{ html: string, formulas: { tex: string, display: boolean }[] }} */
export function markdown(text) {
  /** @type {{ tex: string, display: boolean }[]} */
  const formulas = []
  const references = new Map()

  const formula = ([, block, bracket, environment, , round, inline]) => {
    formulas.push({ tex: block ?? bracket ?? environment ?? round ?? inline, display: (round ?? inline) === undefined })
    return `<span data-formula="${formulas.length - 1}"></span>`
  }
  /** HTML of the author's own, in which formulas count all the same. */
  const own = (html) => html.replace(new RegExp(FORMULA.source, 'g'), (...match) => formula(match))

  /** The end of a bracket that starts at `index`, past others inside. */
  function closing(source, index) {
    for (let depth = 0, place = index; place < source.length; place += 1) {
      if (source[place] === '\\') place += 1
      else if (source[place] === '[') depth += 1
      else if (source[place] === ']' && (depth -= 1) === 0) return place
    }
    return -1
  }

  function inline(source, depth = 0) {
    if (depth > 30) return escaped(source)
    let html = ''
    for (let index = 0; index < source.length; ) {
      const sign = source[index]
      const before = source[index - 1] ?? ' '
      let match = null
      if ((sign === '$' || sign === '\\') && (match = at(FORMULA, source, index))) html += formula(match)
      else if (sign === '\\' && (match = at(/\\([!-/:-@[-`{-~])/y, source, index))) html += escaped(match[1])
      else if (sign === '\\' && (match = at(/\\\n/y, source, index))) html += '<br>'
      else if (sign === '`' && (match = at(/(`+)(?!`)([^]*?[^`])\1(?!`)/y, source, index))) html += `<code>${escaped(match[2].replace(/\n/g, ' ').replace(/^ (.*[^ ].*) $/, '$1'))}</code>`
      else if (sign === '`' && (match = at(/`+/y, source, index))) html += match[0]
      else if (sign === '<' && (match = at(/<((?:https?|mailto):[^\s<>]+)>/y, source, index))) html += `<a href="${escaped(match[1])}">${escaped(match[1])}</a>`
      else if (sign === '<' && (match = at(TAG, source, index))) html += match[0]
      else if (sign === '&' && (match = at(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/iy, source, index))) html += match[0]
      else if (sign === '[' || (sign === '!' && source[index + 1] === '[')) {
        const start = sign === '!' ? index + 1 : index
        const end = closing(source, start)
        const label = end < 0 ? '' : source.slice(start + 1, end)
        const direct = end < 0 ? null : at(LINK_END, source, end + 1)
        const named = end < 0 || direct ? null : at(/\s?\[([^\]]*)\]/y, source, end + 1)
        const known = direct ? null : references.get((named?.[1] || label).toLowerCase())
        const to = direct ? { href: direct[1] ?? direct[2], title: direct[3] ?? direct[4] } : known
        if (to) {
          const href = escaped(to.href.replace(/\\([!-/:-@[-`{-~])/g, '$1'))
          const title = to.title ? ` title="${escaped(to.title)}"` : ''
          html += sign === '!' ? `<img src="${href}" alt="${escaped(label)}"${title}>` : `<a href="${href}"${title}>${inline(label, depth + 1)}</a>`
          index = end + 1 + (direct ?? named ?? [''])[0].length
        } else {
          html += sign
          index += 1
        }
        continue
      } else if ((sign === '*' || (sign === '_' && !/[\p{L}\p{N}]/u.test(before))) && (match = at(sign === '*' ? /(\*{1,3})(?=[^\s*])([^]*?[^\s\\])\1(?!\*)/y : /(_{1,3})(?=[^\s_])([^]*?[^\s\\])\1(?![\p{L}\p{N}_])/uy, source, index))) {
        const inner = inline(match[2], depth + 1)
        html += [`<em>${inner}</em>`, `<strong>${inner}</strong>`, `<em><strong>${inner}</strong></em>`][match[1].length - 1]
      } else if (sign === '~' && (match = at(/~~(?=\S)([^]*?\S)~~/y, source, index))) html += `<del>${inline(match[1], depth + 1)}</del>`
      else if (sign === 'h' && !/[\w/]/.test(before) && (match = at(/https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]}*_]/y, source, index))) html += `<a href="${escaped(match[0])}">${escaped(match[0])}</a>`
      else if (sign === ' ' && (match = at(/ {2,}\n/y, source, index))) html += '<br>'
      else html += escaped(sign)
      index += match ? match[0].length : 1
    }
    return html
  }

  /** The cells of a table's line; a bar in code or in a formula parts none. */
  function split(line) {
    const cells = ['']
    for (const [part] of line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').matchAll(/\\\||`[^`]*`|\$[^$]*\$|[^]/g)) {
      if (part === '|') cells.push('')
      else cells[cells.length - 1] += part === '\\|' ? '|' : part
    }
    return cells.map((cell) => cell.trim())
  }

  /** A formula of several lines that has begun: whatever its lines start with, they are its own. */
  const open = (source) => (source.match(/\$\$/g)?.length ?? 0) % 2 === 1 || (source.match(/\\begin\{/g)?.length ?? 0) > (source.match(/\\end\{/g)?.length ?? 0) || (source.match(/\\\\\[/g)?.length ?? 0) > (source.match(/\\\\\]/g)?.length ?? 0)
  const table = (lines, index) => lines[index].includes('|') && index + 1 < lines.length && lines[index + 1].includes('-') && DELIMITERS.test(lines[index + 1]) && split(lines[index]).length === split(lines[index + 1]).length
  const starts = (lines, index) => {
    const line = lines[index]
    const item = ITEM.exec(line)
    return HEADING.test(line) || FENCE.test(line) || RULE.test(line) || /^ {0,3}>/.test(line) || BLOCK_TAG.test(line) || (item !== null && item[3] !== '' && (!/\d/.test(item[2]) || parseInt(item[2], 10) === 1)) || table(lines, index)
  }

  /** @param {string[]} lines @param {number} [depth] @param {boolean} [tight] in a list without empty lines, where a text is no paragraph */
  function blocks(lines, depth = 0, tight = false) {
    if (depth > 30) return escaped(lines.join('\n'))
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
        const [, indent, fence, info] = match
        const code = []
        const end = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`)
        for (index += 1; index < lines.length && !end.test(lines[index]); index += 1) code.push(lines[index].replace(new RegExp(`^ {0,${indent.length}}`), ''))
        index += 1
        html += `<pre data-language="${escaped(info.trim().split(/[\s{,]/)[0])}"><code>${escaped(code.join('\n'))}</code></pre>`
      } else if ((match = HEADING.exec(line))) {
        const [, { length: level }, title = ''] = match
        html += `<h${level} id="${escaped(slug(title))}">${inline(title)}</h${level}>`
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
      } else if (BLOCK_TAG.test(line)) {
        const whole = /^ {0,3}<(pre|script|style)\b/i.exec(line)
        const raw = []
        while (index < lines.length && (whole || lines[index].trim() !== '')) {
          raw.push(lines[index++])
          if (whole && raw.at(-1).toLowerCase().includes(`</${whole[1].toLowerCase()}>`)) break
        }
        html += whole ? raw.join('\n') : own(raw.join('\n'))
      } else if (table(lines, index)) {
        const head = split(line)
        const sides = split(lines[index + 1]).map((cell) => (/^:-*:$/.test(cell) ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : ''))
        const row = (cells, tag) => `<tr>${head.map((_cell, column) => `<${tag}${sides[column] ? ` align="${sides[column]}"` : ''}>${inline(cells[column] ?? '')}</${tag}>`).join('')}</tr>`
        html += `<table><thead>${row(head, 'th')}</thead><tbody>`
        for (index += 2; index < lines.length && lines[index].trim() !== '' && !(starts(lines, index) && !lines[index].includes('|')); index += 1) html += row(split(lines[index]), 'td')
        html += '</tbody></table>'
      } else {
        let paragraph = line.trimStart()
        let level = 0
        for (index += 1; index < lines.length && (open(paragraph) || lines[index].trim() !== ''); index += 1) {
          const under = open(paragraph) ? null : /^ {0,3}(=+|-+)\s*$/.exec(lines[index])
          if (under) {
            level = under[1][0] === '=' ? 1 : 2
            index += 1
            break
          }
          if (!open(paragraph) && starts(lines, index)) break
          paragraph += `\n${open(paragraph) ? lines[index] : lines[index].trimStart()}`
        }
        paragraph = paragraph.trimEnd()
        html += level ? `<h${level} id="${escaped(slug(paragraph))}">${inline(paragraph)}</h${level}>` : tight ? `${inline(paragraph)}\n` : `<p>${inline(paragraph)}</p>`
      }
    }
    return html
  }

  function listAt(lines, from, depth) {
    const first = /** @type {RegExpExecArray} */ (ITEM.exec(lines[from]))
    const ordered = /\d/.test(first[2])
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
      if (empty && index < lines.length && ITEM.test(lines[index]) && kind(/** @type {RegExpExecArray} */ (ITEM.exec(lines[index]))) === kind(first)) loose = true
      items.push(content)
    }
    const start = ordered ? parseInt(first[2], 10) : 1
    const inner = items.map((content) => {
      const task = /^\[([ xX])\]\s+/.exec(content[0])
      if (task) content[0] = content[0].slice(task[0].length)
      return `<li>${task ? `<input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'}> ` : ''}${blocks(content, depth + 1, !loose)}</li>`
    })
    const tag = ordered ? 'ol' : 'ul'
    return { html: `<${tag}${start === 1 ? '' : ` start="${start}"`}>${inner.join('')}</${tag}>`, next: index }
  }

  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^[ \t]+/, (space) => space.replace(/\t/g, '    ')))
  const kept = lines.filter((line) => {
    const reference = REFERENCE.exec(line)
    if (reference && !reference[1].startsWith('^')) references.set(reference[1].toLowerCase(), { href: reference[2], title: reference[3] })
    return !reference || reference[1].startsWith('^')
  })
  return { html: blocks(kept), formulas }
}
