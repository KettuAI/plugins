// Makes HTML from a notebook safe to show: only elements and attributes that show something are
// taken over, one by one. The page has no network, and no script in the HTML ever runs.

const TAGS = new Set(
  'a abbr b bdi bdo big blockquote br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure font h1 h2 h3 h4 h5 h6 hr i img input ins kbd label li mark meter ol p pre progress q rp rt ruby s samp section small span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr'.split(' '),
)
/** Gone with all that is in them; of any other unknown element what is in it stays. */
const GONE = new Set('audio button canvas embed frame iframe link math meta noscript object script select style template textarea title video x-frame'.split(' '))
const ATTRIBUTES = new Set('align alt border cellpadding cellspacing checked color colspan dir disabled height hidden lang max min open reversed rowspan span start style title valign value width bgcolor data-formula data-language'.split(' '))
const OWN = new Set(['class', 'id', 'for', 'name'])

/**
 * @param {string} html
 * @param {{ own?: boolean, id?: (name: string) => string }} [options] `own` keeps names and style sheets, for HTML shown in a tree of its own
 * @returns {DocumentFragment}
 */
export function clean(html, { own = false, id = (name) => name } = {}) {
  // Kettu refuses text with such an element in it as a whole.
  const text = html.replace(/<(\/?)(?:iframe|frame|frameset|object|embed)\b/gi, '<$1x-frame').replace(/srcdoc/gi, 'x-doc')
  const parsed = new DOMParser().parseFromString(text, 'text/html')
  const whole = document.createDocumentFragment()
  /** @param {Node} from @param {Node} to */
  const take = (from, to) => {
    for (const node of from.childNodes) {
      if (node.nodeType === 3) to.append(node.nodeValue ?? '')
      if (node.nodeType !== 1) continue
      const tag = node.localName
      if (tag === 'svg') {
        // As a picture it is drawn without any of its scripts or links.
        const image = document.createElement('img')
        node.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
        image.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(node))}`
        to.append(image)
      } else if (tag === 'style' && own) {
        const style = document.createElement('style')
        style.textContent = node.textContent
        to.append(style)
      } else if (GONE.has(tag) || (tag === 'input' && !/^(?:checkbox|radio)$/i.test(node.getAttribute('type') ?? ''))) continue
      else if (!TAGS.has(tag)) take(node, to)
      else {
        const element = document.createElement(tag)
        if (tag === 'input') element.setAttribute('type', node.getAttribute('type'))
        for (const { name, value } of node.attributes) {
          if (ATTRIBUTES.has(name) || (own && OWN.has(name))) element.setAttribute(name, value)
          else if (name === 'id' || name === 'name') element.id = id(value)
          else if (name === 'href' && /^(?:https?:|mailto:|#)/i.test(value.trim())) element.dataset.href = value.trim()
          else if (name === 'src' && tag === 'img') {
            if (/^data:image\//i.test(value.trim())) element.src = value.trim()
            else element.dataset.src = value.trim()
          }
        }
        // Beside the cells of others nothing may lie over them.
        if (!own) element.style.position = element.style.zIndex = ''
        if (element.dataset.href) {
          element.tabIndex = 0
          element.setAttribute('role', 'link')
        }
        take(node, element)
        to.append(element)
      }
    }
  }
  take(parsed.body, whole)
  // Parsing moves a style sheet that comes first to the head.
  if (own) for (const style of [...parsed.head.querySelectorAll('style')].reverse()) whole.prepend(Object.assign(document.createElement('style'), { textContent: style.textContent }))
  return whole
}
