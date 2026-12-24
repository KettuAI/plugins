// The colours of code: comments, texts, numbers, words of the language and calls. Not a parser.

const words = (text) => new Set(text.split(' '))
const LANGUAGES = {
  python: {
    comment: '#[^\\n]*',
    text: `[rbfuRBFU]{0,2}(?:"""[^]*?(?:"""|$)|'''[^]*?(?:'''|$)|"(?:[^"\\\\\\n]|\\\\[^])*"?|'(?:[^'\\\\\\n]|\\\\[^])*'?)`,
    words: words('False None True and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield self'),
  },
  r: {
    comment: '#[^\\n]*',
    text: `"(?:[^"\\\\]|\\\\[^])*"?|'(?:[^'\\\\]|\\\\[^])*'?`,
    words: words('if else repeat while function for in next break TRUE FALSE NULL NA NaN Inf library require'),
  },
  julia: {
    comment: '#=[^]*?=#|#[^\\n]*',
    text: `"""[^]*?(?:"""|$)|"(?:[^"\\\\]|\\\\[^])*"?`,
    words: words('abstract baremodule begin break catch const continue do else elseif end export false finally for function global if import in isa let local macro module mutable nothing quote return struct true try type using where while'),
  },
  sql: {
    comment: '--[^\\n]*|/\\*[^]*?(?:\\*/|$)',
    text: `'(?:[^']|'')*'?|"[^"]*"?`,
    words: words('add all alter and as asc between by case cast create cross delete desc distinct drop else end exists from full group having if in index inner insert into is join key left like limit not null offset on or order outer over partition primary replace right select set table then union unique update using values view when where with'),
    anyCase: true,
  },
  shell: {
    comment: '(?<![^\\s;(])#[^\\n]*',
    text: `"(?:[^"\\\\]|\\\\[^])*"?|'[^']*'?`,
    words: words('case do done elif else esac exit export fi for function if in local return set then unset until while'),
  },
  c: {
    comment: '//[^\\n]*|/\\*[^]*?(?:\\*/|$)',
    text: '"(?:[^"\\\\\\n]|\\\\[^])*"?|\'(?:[^\'\\\\\\n]|\\\\[^])*\'?|`(?:[^`\\\\]|\\\\[^])*`?',
    words: words('abstract as async auto await bool break case catch char class const continue def default defer delete do double else enum export extends false final float fn for from func function go if impl implements import in int interface let long match module mut namespace new nil null object of override package private protected pub public return self short static struct super switch template this throw trait true try type typeof undefined unsigned use using val var virtual void volatile where while with yield'),
  },
}
const NAMES = {
  python: 'python', ipython: 'python', python3: 'python', ipython3: 'python', py: 'python', sage: 'python', r: 'r', julia: 'julia', jl: 'julia', sql: 'sql', postgresql: 'sql', mysql: 'sql', sqlite: 'sql', bash: 'shell', sh: 'shell', shell: 'shell', zsh: 'shell', console: 'shell',
}
for (const name of 'c c++ cpp cpp11 cpp14 cpp17 c# csharp java javascript js jsx typescript ts tsx kotlin scala go rust swift json groovy php dart f# fsharp'.split(' ')) NAMES[name] = 'c'

const known = new Map()
function patternOf(name) {
  const { comment, text } = LANGUAGES[name]
  const pattern = known.get(name) ?? new RegExp(`(?<comment>${comment})|(?<text>${text})|(?<number>(?<![\\w.])(?:0[xXbBoO][\\da-fA-F_]+|\\d[\\d_]*(?:\\.[\\d_]*)?(?:[eE][+-]?\\d+)?|\\.\\d+)\\w?)|(?<mark>(?<![\\w)\\]]\\s*)@[\\w.]+)|(?<word>[\\p{L}_][\\p{L}\\p{N}_]*)`, 'gu')
  known.set(name, pattern)
  return pattern
}

/** Pieces of code by kind; one without a kind is as it is. @param {string} code @param {string} language @returns {{ text: string, kind?: string }[]} */
export function pieces(code, language) {
  const name = NAMES[language.toLowerCase()]
  if (!name || code.length > 200_000) return [{ text: code }]
  if (name === 'python') {
    // What the notebook, not Python, runs: a cell for another program, a command, a setting.
    const cell = /^\s*%%(\w+)[^\n]*(?:\n|$)/.exec(code)
    if (cell) return [{ text: cell[0], kind: 'magic' }, ...pieces(code.slice(cell[0].length), /^(?:time|timeit|capture|prun)$/.test(cell[1]) ? 'python' : cell[1])]
    const line = /^[ \t]*(?:%\w+|!)[^\n]*/m.exec(code)
    if (line) return [...(line.index ? pieces(code.slice(0, line.index), language) : []), { text: line[0], kind: 'magic' }, ...pieces(code.slice(line.index + line[0].length), language)]
  }
  const { words: reserved, anyCase } = LANGUAGES[name]
  const all = []
  let from = 0
  let before = ''
  for (const match of code.matchAll(patternOf(name))) {
    const [text] = match
    const { word } = match.groups
    let kind = match.groups.comment !== undefined ? 'comment' : match.groups.text !== undefined ? 'text' : match.groups.number !== undefined ? 'number' : match.groups.mark !== undefined ? 'mark' : undefined
    if (word !== undefined) {
      const member = code[match.index - 1] === '.'
      if (!member && reserved.has(anyCase ? word.toLowerCase() : word)) kind = 'word'
      else if (/^\s*\(/.test(code.slice(match.index + text.length, match.index + text.length + 20)) || /^(?:def|class|function|func|fn|struct)$/.test(before)) kind = 'call'
      before = word
    }
    if (!kind) continue
    if (match.index > from) all.push({ text: code.slice(from, match.index) })
    all.push({ text, kind })
    from = match.index + text.length
  }
  if (from < code.length) all.push({ text: code.slice(from) })
  return all
}
