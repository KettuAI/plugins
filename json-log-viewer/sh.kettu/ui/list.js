// A list of any length, of which only what is on screen is in the page.

/** The tallest a box may be: past it a browser loses count. */
const TALLEST = 8_000_000
const BESIDE = 6

export class List {
  /** @param {HTMLElement} box @param {HTMLElement} space @param {HTMLElement} rows */
  constructor(box, space, rows) {
    this.box = box
    this.space = space
    this.rows = rows
    this.count = 0
    this.height = 24
    this.draw = (/** @type {number} */ _index) => document.createElement('div')
    this.shown = ''
    this.moved = () => {}
    box.addEventListener('scroll', () => {
      this.paint()
      this.moved()
    })
    new ResizeObserver(() => this.paint()).observe(box)
  }
  get tall() {
    return this.count * this.height
  }
  /** How far the list goes on for each pixel of the bar. */
  get scale() {
    const view = this.box.clientHeight
    return this.tall > TALLEST ? (this.tall - view) / (TALLEST - view) : 1
  }
  get top() {
    return this.box.scrollTop * this.scale
  }
  /** @param {number} count @param {number} height @param {(index: number) => HTMLElement} draw */
  set(count, height, draw) {
    this.count = count
    this.height = height
    this.draw = draw
    this.rows.style.setProperty('--row', `${height}px`)
    this.space.style.height = `${Math.min(this.tall, TALLEST)}px`
    this.shown = ''
    this.paint()
  }
  paint() {
    const view = this.box.clientHeight
    const top = Math.max(0, Math.min(this.top, this.tall - view))
    const first = Math.max(0, Math.floor(top / this.height) - BESIDE)
    const last = Math.min(this.count, Math.ceil((top + view) / this.height) + BESIDE)
    // Where a row stands on the bar's own scale, which is not that of the list when it is very long.
    this.rows.style.transform = `translateY(${this.box.scrollTop - top + first * this.height}px)`
    const shown = `${first}-${last}`
    if (shown === this.shown) return
    this.shown = shown
    const drawn = []
    for (let index = first; index < last; index += 1) drawn.push(this.draw(index))
    this.rows.replaceChildren(...drawn)
  }
  again() {
    this.shown = ''
    this.paint()
  }
  get first() {
    return Math.floor(this.top / this.height)
  }
  /** Whether the last row is on screen. */
  get ended() {
    return this.top + this.box.clientHeight >= this.tall - this.height
  }
  /** @param {number} index */
  toTop(index) {
    this.box.scrollTop = (index * this.height) / this.scale
    this.paint()
  }
  toEnd() {
    this.box.scrollTop = this.space.offsetHeight
    this.paint()
  }
  /** Brings a row on screen, in the middle when it was far. @param {number} index */
  show(index) {
    const view = this.box.clientHeight
    const from = index * this.height
    if (from >= this.top && from + this.height <= this.top + view) return
    const near = from + this.height > this.top - view && from < this.top + 2 * view
    const to = !near ? from - view / 2 : from < this.top ? from : from + this.height - view
    this.box.scrollTop = Math.max(0, to) / this.scale
    this.paint()
  }
}
