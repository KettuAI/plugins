// A drawing: only to be seen in the Files panel, and to be drawn in where it has a tab of its own.
// The script reads and writes the file; this page draws it, says what changed, and takes what
// somebody else changed in the meantime.
import { Component, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  CaptureUpdateAction,
  Excalidraw,
  Footer,
  MainMenu,
  exportToBlob,
  exportToSvg,
  getSceneVersion,
  restore,
  restoreElements,
  serializeAsJSON,
  useDevice,
} from '@excalidraw/excalidraw'
import '@excalidraw/excalidraw/index.css'
import './style.css'

const TEXT = {
  en: {
    saving: 'Saving…',
    saved: 'Saved',
    unsaved: 'Not saved',
    loading: 'Reading…',
    edit: 'Edit',
    changed: 'The file changed while you were drawing.',
    theirs: 'Load the file',
    mine: 'Keep my drawing',
    png: 'Save as PNG beside it',
    svg: 'Save as SVG beside it',
    retry: 'Try again',
    broken: 'The drawing cannot be shown: {why}',
    website: 'Website',
  },
  'zh-CN': {
    saving: '正在保存…',
    saved: '已保存',
    unsaved: '未保存',
    loading: '正在读取…',
    edit: '编辑',
    changed: '你在画的时候，文件被改动了。',
    theirs: '载入文件里的内容',
    mine: '保留我画的',
    png: '另存为同目录的 PNG',
    svg: '另存为同目录的 SVG',
    retry: '重试',
    broken: '无法显示这幅图：{why}',
    website: '网页',
  },
}
const t = (key, values = {}) => (TEXT[kettu.locale] ?? TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')

/** One message holds 1 MB of JSON, where a sign of Chinese or a quote may take more than one. */
const PART = 262_144
const SAVE_AFTER_MS = 700
/** Kettu closes a page that says more than 8 MB at once, and lets it say 4 MB a second after that. */
const BURST = 6_000_000
const EACH_MS = 3_000
let sent = 0
let budget = BURST
let last = performance.now()
/** Sends a text of any length, in parts the script puts together again; each part ends at a whole character. */
async function send(type, text, more = {}) {
  sent += 1
  const id = sent
  const cuts = [0]
  while (cuts.at(-1) < text.length) {
    let end = Math.min(text.length, cuts.at(-1) + PART)
    if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end -= 1
    cuts.push(end)
  }
  // Base64 is written part by part too, and four of its signs are three bytes: PART is a multiple.
  const parts = Math.max(1, cuts.length - 1)
  for (let part = 0; part < parts; part += 1) {
    const now = text.slice(cuts[part], cuts[part + 1])
    const bytes = new TextEncoder().encode(JSON.stringify(now)).length
    budget = Math.min(BURST, budget + (performance.now() - last) * EACH_MS)
    last = performance.now()
    if (budget < bytes) await new Promise((resolve) => setTimeout(resolve, (bytes - budget) / EACH_MS))
    budget -= bytes
    kettu.postMessage({ type, id, part, parts, text: now, ...more })
  }
}

/** A drawing from the file's text; an empty file is an empty drawing. */
function sceneOf(text) {
  // trim() also takes away the mark some editors put at the start of a file.
  const data = JSON.parse(text.trim() || '{}')
  if (typeof data !== 'object' || data === null || (data.elements !== undefined && !Array.isArray(data.elements))) throw new Error('JSON')
  return { ...restore(data, null, null, { repairBindings: true }), source: typeof data.source === 'string' ? data.source : 'https://excalidraw.com' }
}

/** Once the page has a size: its frame has none while Kettu shows it for the first time. */
const sized = () =>
  new Promise((resolve) => {
    const watch = new ResizeObserver(([{ contentRect }]) => {
      if (contentRect.width < 50 || contentRect.height < 50) return
      watch.disconnect()
      resolve()
    })
    watch.observe(document.getElementById('root'))
  })

class Guard extends Component {
  state = { error: null }
  static getDerivedStateFromError(error) {
    return { error }
  }
  render() {
    const { error } = this.state
    return error ? <p className="message">{t('broken', { why: String(error.message ?? error) })}</p> : this.props.children
  }
}

/** How the file is; the editor's narrow form has no footer to hold it. */
function State({ narrow, state, children }) {
  return useDevice().editor.isMobile === narrow ? <span className={`state ${state}${narrow ? ' narrow' : ''}`}>{children}</span> : null
}

function Editor() {
  const [file, setFile] = useState(null)
  const [problem, setProblem] = useState(null)
  const [state, setState] = useState('saved')
  const [conflict, setConflict] = useState(null)
  const [mode, setMode] = useState(kettu.theme.mode)
  const api = useRef(null)
  /** The version of the elements, and the rest that is saved, as the file has them. */
  const known = useRef(null)
  const latest = useRef(null)
  const timer = useRef(0)
  const saving = useRef(null)
  /** What made the file, which stays as it says: this page's own address means nothing to others. */
  const source = useRef('')

  const mark = (elements, appState, files) =>
    `${getSceneVersion(elements)} ${elements.length} ${appState.viewBackgroundColor} ${appState.gridModeEnabled} ${Object.keys(files).length}`

  /** Shows the whole drawing, then all of each text: it is cut off where the file says it is narrower than it is, as agents often guess it. */
  const fit = useCallback(async (first = false) => {
    /** What is shown now, as long as it is still what the file holds. */
    const untouched = () => {
      const now = latest.current
      return api.current && now && mark(now.elements, now.appState, now.files) === known.current ? now : null
    }
    if (first) await sized()
    // The editor hears of its size, and begins to read its fonts.
    await new Promise((resolve) => setTimeout(resolve, 100))
    const shown = first ? untouched() : null
    // Not after the fonts, which take seconds on a busy computer.
    if (shown?.elements.length > 0) api.current.scrollToContent(shown.elements, { fitToContent: true, animate: false })
    // Text is measured with them.
    await document.fonts.ready
    const now = untouched()
    if (!now) return
    // The editor notes what it made of the file itself as something to take back.
    if (first) api.current.history.clear()
    const elements = api.current.getSceneElementsIncludingDeleted()
    const measured = new Map(restoreElements(elements, null, { repairBindings: true, refreshDimensions: true }).map((element) => [element.id, element]))
    const cut = (element) => {
      const real = measured.get(element.id)
      return element.type === 'text' && !element.isDeleted && real && (real.width > element.width + 2 || real.height > element.height + 2)
    }
    if (!elements.some(cut)) return
    // A new version, or the editor would take back the old size with the next undo.
    const next = elements.map((element) => (cut(element) ? { ...measured.get(element.id), version: element.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) } : element))
    known.current = mark(next.filter((element) => !element.isDeleted), now.appState, now.files)
    api.current.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER })
  }, [])

  const save = useCallback((force = false) => {
    clearTimeout(timer.current)
    const now = latest.current
    if (!now || saving.current !== null) return
    const wanted = mark(now.elements, now.appState, now.files)
    if (!force && wanted === known.current) return setState('saved')
    setState('saving')
    const text = serializeAsJSON(now.elements, now.appState, now.files, 'local').replace(/"source": "[^"]*"/, () => `"source": ${JSON.stringify(source.current)}`)
    saving.current = { id: sent + 1, mark: wanted }
    send('save', text, { force })
  }, [])

  useEffect(() => {
    const parts = { current: [] }
    const stop = kettu.onMessage((message) => {
      if (message.type === 'file') {
        // They come in their order, and from the start again when the file was written meanwhile.
        if (message.part === 0) parts.current = []
        parts.current.push(message.text)
        if (!message.last) return
        const text = parts.current.join('')
        parts.current = []
        let scene
        try {
          scene = sceneOf(text)
        } catch (error) {
          return setProblem(t('broken', { why: String(error.message ?? error) }))
        }
        source.current = scene.source
        setProblem(null)
        setConflict(null)
        setState('saved')
        const files = scene.files ?? {}
        if (!api.current) return setFile({ scene, readOnly: message.readOnly, note: message.note, edit: message.edit })
        saving.current = null
        clearTimeout(timer.current)
        known.current = mark(scene.elements, { ...api.current.getAppState(), viewBackgroundColor: scene.appState.viewBackgroundColor }, files)
        api.current.addFiles(Object.values(files))
        api.current.updateScene({
          elements: scene.elements,
          appState: { viewBackgroundColor: scene.appState.viewBackgroundColor },
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        })
        fit()
      } else if (message.type === 'saved' && message.id === saving.current?.id) {
        known.current = saving.current.mark
        saving.current = null
        setConflict(null)
        setProblem(null)
        setState('saved')
        // What was drawn while it was being written.
        save()
      } else if (message.type === 'changed') {
        // Somebody else wrote the file. Without changes of one's own it is simply read again.
        const now = latest.current
        const own = now && known.current !== null && mark(now.elements, now.appState, now.files) !== known.current
        if (own || message.id === saving.current?.id) {
          saving.current = null
          clearTimeout(timer.current)
          setState('unsaved')
          setConflict(true)
        } else kettu.postMessage({ type: 'open' })
      } else if (message.type === 'problem') {
        if (message.id === saving.current?.id) {
          saving.current = null
          setState('unsaved')
        }
        setProblem(message.text)
      } else if (message.type === 'exported') api.current?.setToast({ message: message.text, duration: 4000 })
    })
    const untheme = kettu.onTheme((theme) => setMode(theme.mode))
    kettu.postMessage({ type: 'open' })
    return () => {
      stop()
      untheme()
    }
  }, [save, fit])

  const changed = useCallback(
    (elements, appState, files) => {
      if (appState.isLoading) return
      latest.current = { elements, appState, files }
      const now = mark(elements, appState, files)
      if (known.current === null) {
        // What was loaded: there is nothing to save.
        known.current = now
        return void fit(true)
      }
      if (now === known.current || file?.readOnly || conflict) return
      setState('unsaved')
      clearTimeout(timer.current)
      timer.current = setTimeout(save, SAVE_AFTER_MS)
    },
    [save, fit, file, conflict],
  )

  const picture = async (kind) => {
    const elements = api.current.getSceneElements()
    const files = api.current.getFiles()
    const appState = { ...api.current.getAppState(), exportBackground: true, exportWithDarkMode: false }
    if (kind === 'svg') return send('export', (await exportToSvg({ elements, files, appState })).outerHTML, { kind })
    const blob = await exportToBlob({ elements, files, appState, mimeType: 'image/png', getDimensions: (width, height) => ({ width: width * 2, height: height * 2, scale: 2 }) })
    const address = await new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.readAsDataURL(blob)
    })
    send('export', address.slice(address.indexOf(',') + 1), { kind })
  }

  if (!file) return <p className="message">{problem ?? t('loading')}</p>
  const { DefaultItems } = MainMenu
  return (
    <>
      {(conflict || problem || file.note) && (
        <div className={conflict || problem ? 'bar warning' : 'bar'} role="alert">
          <span>{conflict ? t('changed') : (problem ?? file.note)}</span>
          {conflict && (
            <>
              <button onClick={() => kettu.postMessage({ type: 'open' })}>{t('theirs')}</button>
              <button
                onClick={() => {
                  setConflict(null)
                  save(true)
                }}
              >
                {t('mine')}
              </button>
            </>
          )}
          {!conflict && problem && <button onClick={() => save(true)}>{t('retry')}</button>}
        </div>
      )}
      <div className={file.readOnly ? 'editor picture' : 'editor'}>
        {file.edit && (
          <button className="edit" onClick={() => kettu.postMessage({ type: 'edit' })}>
            {t('edit')}
          </button>
        )}
        <Excalidraw
          excalidrawAPI={(value) => (api.current = value)}
          initialData={{ ...file.scene, scrollToContent: true }}
          onChange={changed}
          theme={mode}
          langCode={kettu.locale === 'zh-CN' ? 'zh-CN' : 'en'}
          viewModeEnabled={file.readOnly}
          autoFocus={false}
          handleKeyboardGlobally={false}
          aiEnabled={false}
          validateEmbeddable={false}
          renderEmbeddable={(element) => <div className="website">{element.link ?? t('website')}</div>}
          onLinkOpen={(_element, event) => event.preventDefault()}
          UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, toggleTheme: false } }}
        >
          <MainMenu>
            <MainMenu.Item onSelect={() => picture('png')}>{t('png')}</MainMenu.Item>
            <MainMenu.Item onSelect={() => picture('svg')}>{t('svg')}</MainMenu.Item>
            <MainMenu.Separator />
            <DefaultItems.SearchMenu />
            <DefaultItems.Help />
            <DefaultItems.ClearCanvas />
            <MainMenu.Separator />
            <DefaultItems.ChangeCanvasBackground />
          </MainMenu>
          {!file.readOnly && (
            <State narrow state={state}>
              {t(state)}
            </State>
          )}
          <Footer>
            {!file.readOnly && (
              <State narrow={false} state={state}>
                {t(state)}
              </State>
            )}
          </Footer>
        </Excalidraw>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')).render(
  <Guard>
    <Editor />
  </Guard>,
)
