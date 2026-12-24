// @ts-check

// What a project is built from. Its lock files are read here; only the names and versions of public
// packages go out: to OSV (api.osv.dev) for known vulnerabilities, and to deps.dev
// (api.deps.dev) for when a package was published and which version is the latest.

/** @typedef {import('../../types/index.d.ts').PageBlock} PageBlock */
/** @typedef {import('../../types/index.d.ts').PageViewData} PageViewData */
/** @typedef {import('../../types/index.d.ts').ViewBadge} ViewBadge */
/** @typedef {import('../../types/index.d.ts').ViewRow} ViewRow */
/** @typedef {import('../../types/index.d.ts').ViewContext} ViewContext */
/** @typedef {import('../../types/index.d.ts').SlotItem} SlotItem */
/** @typedef {'npm' | 'pypi' | 'cargo' | 'go' | 'gem' | 'php' | 'nuget' | 'pub' | 'maven'} Eco */
/** @typedef {{ session: string } | { project: string }} Place */
/**
 * @typedef {object} Found A package as one lock file has it.
 * @property {string} name
 * @property {string} version
 * @property {boolean | null} direct Whether the project asks for it itself. Null when the file does not say.
 * @property {string[]} needs What it needs, as `name@version`.
 * @property {string} [host] Where it comes from, when that is not the public registry.
 */
/** @typedef {Omit<Found, 'needs'> & { id: string, eco: Eco, needs: string[], files: string[] }} Package `id` and `needs` as `eco:name@version`. */
/** @typedef {{ path: string, kind: string, eco: Eco, count: number, mark: string, failed?: boolean }} LockFile */
/** @typedef {'malware' | 'critical' | 'high' | 'medium' | 'low' | 'unknown' | 'note'} Severity */
/** @typedef {{ id: string, cve: string, title: string, severity: Severity, fixed: string | null }} Flaw */
/** What is known of an advisory for one package. @typedef {{ modified: string, names: string[], title: string, severity: Severity, ranges: [string, string | null, string | null][] }} Advisory */
/** @typedef {{ at: number, missing?: boolean, unseen?: boolean, latest?: string, latestAt?: number | null, first?: number | null, published?: number | null, deprecated?: boolean, licences?: string[], source?: string }} Facts */
/** @typedef {{ id: string, direct: boolean | null, via: string[], flaws: Flaw[] }} Bad */
/** @typedef {{ id: string, direct: boolean | null, via: string[], from: string[], facts: Facts | null, flaws: Flaw[], secret?: boolean }} Fresh */
/** @typedef {'none' | 'same' | 'changed' | 'first' | 'large'} Change What Git says about the lock files: no repository, nothing changed, changed, new files, or too large to compare. */
/**
 * @typedef {object} Report
 * @property {number} at
 * @property {LockFile[]} files
 * @property {number} total
 * @property {number} direct
 * @property {Bad[]} bad
 * @property {{ change: Change, items: Fresh[], more: number }} fresh
 * @property {{ hidden: number, hosts: string[], other: number }} kept Packages not looked up.
 * @property {string[]} asked The packages the project asks for itself, for the search for newer versions.
 * @property {{ at: number, rows: { id: string, latest: string, at: number | null, deprecated: boolean }[], failed: number } | null} newer
 * @property {string | null} problem
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** A package that is younger, or a version, is worth a look: most bad ones are found within days. */
const YOUNG = 30 * DAY
const JUST_OUT = 3 * DAY
const FRESH_FOR = 6 * HOUR
const MOST_FILES = 25
const MOST_FRESH = 120
const MOST_ADVISORIES = 250
const MOST_NEWER = 200

/** @type {Record<Eco, { label: string, osv: string, deps?: string, page: (name: string, version: string) => string }>} */
const ECOS = {
  npm: { label: 'npm', osv: 'npm', deps: 'npm', page: (name, version) => `https://www.npmjs.com/package/${name}/v/${version}` },
  pypi: { label: 'PyPI', osv: 'PyPI', deps: 'pypi', page: (name, version) => `https://pypi.org/project/${name}/${version}/` },
  cargo: { label: 'crates.io', osv: 'crates.io', deps: 'cargo', page: (name, version) => `https://crates.io/crates/${name}/${version}` },
  go: { label: 'Go', osv: 'Go', deps: 'go', page: (name, version) => `https://pkg.go.dev/${name}@v${version}` },
  gem: { label: 'RubyGems', osv: 'RubyGems', deps: 'rubygems', page: (name, version) => `https://rubygems.org/gems/${name}/versions/${version}` },
  php: { label: 'Packagist', osv: 'Packagist', page: (name) => `https://packagist.org/packages/${name}` },
  nuget: { label: 'NuGet', osv: 'NuGet', deps: 'nuget', page: (name, version) => `https://www.nuget.org/packages/${name}/${version}` },
  pub: { label: 'pub.dev', osv: 'Pub', page: (name, version) => `https://pub.dev/packages/${name}/versions/${version}` },
  maven: { label: 'Maven', osv: 'Maven', deps: 'maven', page: (name, version) => `https://central.sonatype.com/artifact/${name.replace(':', '/')}/${version}` },
}
/** The public registries and their well-known mirrors, which hold the same packages. */
const PUBLIC = [
  'registry.npmjs.org', 'registry.yarnpkg.com', 'registry.npmmirror.com', 'registry.npm.taobao.org', 'mirrors.cloud.tencent.com', 'mirrors.tencent.com', 'repo.huaweicloud.com', 'mirrors.huaweicloud.com',
  'pypi.org', 'files.pythonhosted.org', 'pypi.python.org', 'pypi.tuna.tsinghua.edu.cn', 'mirrors.tuna.tsinghua.edu.cn', 'mirrors.aliyun.com', 'pypi.doubanio.com', 'pypi.douban.com', 'pypi.mirrors.ustc.edu.cn', 'mirrors.ustc.edu.cn', 'mirrors.bfsu.edu.cn',
  'crates.io', 'index.crates.io', 'rubygems.org', 'index.rubygems.org', 'gems.ruby-china.com', 'packagist.org', 'repo.packagist.org', 'pub.dev', 'pub.dartlang.org', 'pub.flutter-io.cn',
]

const TEXT = {
  en: {
    noPlace: 'Open a session to check its project', noPlaceText: 'The packages of the project beside the session show here.',
    noLock: 'No lock file in this project', noLockText: 'Install the packages once. The lock file that writes says which versions are used, and this reads it.', cannotRead: 'The project could not be read',
    checking: 'Looking up packages', again: 'Check again', packages: 'Packages', asked: '{count} asked for', vulnerable: 'Vulnerable', fresh: 'New here', worst: '{count} serious',
    freshTitle: 'New in this change', freshNote: 'Against the default branch, with what is not committed yet.', freshMore: '{count} more were not looked at.', freshRest: 'Came with them, nothing to note', firstFile: 'The lock file itself is new here, so only what the project asks for is listed.', large: 'The lock file is too large to compare. Only what was added to package.json is listed.', same: 'No package was added or changed in this branch.', noGit: 'This folder has no Git history to compare with.',
    badTitle: 'Known vulnerabilities', noBad: 'No known vulnerabilities', noBadText: 'None of the {count} packages looked up has a published one.', fixedIn: 'Fixed in {version}', noFix: 'No fixed version yet', more: '{title}, and {count} more', via: 'through {path}', itself: 'direct dependency', self: 'The project itself',
    newer: 'Newer versions', newerLook: 'Look for newer versions', newerNote: 'Of the {count} packages the project asks for itself.', newest: 'Everything the project asks for is up to date.', used: 'Used', latest: 'Latest', step: 'Step', major: 'Major', minor: 'Minor', patch: 'Patch', out: 'Published', name: 'Package', newerFailed: '{count} could not be looked up.', newerMost: 'Only the first {count} were looked up.',
    files: 'Lock files', file: 'File', registry: 'Registry', unreadable: 'Could not be read', hidden: '{count} were not looked up, because the settings of this plugin say so.', other: '{count} come from {hosts} and were not looked up, since their names may be private. The settings can change that.',
    source: 'Names and versions were looked up at [OSV](https://osv.dev) and [deps.dev](https://deps.dev).', offline: 'Some packages could not be looked up', offlineText: '{reason}. What is listed may not be complete.', tooMany: 'There are more than {count} advisories. The first are listed.',
    malware: 'Known malware', critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', unknown: 'Not rated', note: 'Notice', missing: 'Not found', unseen: 'Unknown version', young: 'New package', justOut: 'Just published', deprecated: 'Deprecated', secret: 'Not looked up', flaws: '{count} vulnerabilities', flaw: 'Vulnerable',
    missingText: 'deps.dev does not know this package. It may not exist, be private, or have been published only just now. Check the name. If it is private, add it to the private packages in the settings of this plugin, and it is not looked up again.', unseenText: 'deps.dev knows the package and not this version, so it is probably very new.', malwareText: 'It was reported as malicious. Remove it, and treat the keys and sign-ins on this computer as known to others if it was installed.', youngText: 'The package was first published less than a month ago.', justOutText: 'This version came out in the last three days. Bad versions are mostly found in their first days.', deprecatedText: 'Its authors say that this version should no longer be used.', secretText: 'Its name may be private, so nothing was asked about it.',
    published: 'This version', first: 'First published', licence: 'Licence', noLicence: 'None given', usedIn: 'In', brought: 'Needed by', replaced: 'Before', page: 'Page', sourceCode: 'Source code', advisories: 'Advisories', openPage: '{label}', noneKnown: 'No known vulnerabilities in this version.', gone: 'This package is no longer in the project', back: 'All packages', title: '{name} {version}',
    ask: 'Update these packages to versions without known vulnerabilities, run the tests, and tell me what you could not update:', askRisk: 'Look at these new packages, and tell me whether we need them and can trust them:', nothing: 'Nothing found to fix. Open Dependencies in the side panel to check this project.', status: '{count} new', statusRisk: '{count} new to check', statusDetail: 'New packages in this change: {names}',
  },
  'zh-CN': {
    noPlace: '打开一个会话，检查它的项目', noPlaceText: '这里会显示会话所在项目用到的包。',
    noLock: '这个项目里没有锁文件', noLockText: '先安装一次依赖。生成的锁文件写明了实际使用的版本，检查就以它为准。', cannotRead: '无法读取这个项目',
    checking: '正在查询', again: '重新检查', packages: '包', asked: '直接依赖 {count} 个', vulnerable: '有漏洞', fresh: '本次新增', worst: '高危及以上 {count} 个',
    freshTitle: '这次改动新增的包', freshNote: '与默认分支相比，包含还没提交的改动。', freshMore: '另有 {count} 个没有逐个查询。', freshRest: '随它们一起加入，没有异常', firstFile: '锁文件本身是新加的，这里只列出直接依赖。', large: '锁文件太大，无法比较。这里只列出 package.json 里新增的包。', same: '这个分支没有新增或更换包。', noGit: '这个文件夹没有 Git 记录，无法比较。',
    badTitle: '已知漏洞', noBad: '没有已知漏洞', noBadText: '查询的 {count} 个包都没有已公布的漏洞。', fixedIn: '{version} 已修复', noFix: '还没有修复版本', more: '{title}，另有 {count} 个', via: '来自 {path}', itself: '直接依赖', self: '项目自身',
    newer: '可更新的版本', newerLook: '查找新版本', newerNote: '只查 {count} 个直接依赖。', newest: '直接依赖都已是最新版本。', used: '当前', latest: '最新', step: '跨度', major: '大版本', minor: '小版本', patch: '补丁', out: '发布于', name: '包', newerFailed: '{count} 个没有查到。', newerMost: '只查了前 {count} 个。',
    files: '锁文件', file: '文件', registry: '来源', unreadable: '无法读取', hidden: '有 {count} 个包按插件设置没有查询。', other: '有 {count} 个包来自 {hosts}，名字可能不公开，所以没有查询。可以在插件设置里更改。',
    source: '包名和版本在 [OSV](https://osv.dev) 和 [deps.dev](https://deps.dev) 查询。', offline: '有些包没有查到', offlineText: '{reason}。下面的结果可能不完整。', tooMany: '漏洞公告超过 {count} 条，只列出前面的。',
    malware: '恶意包', critical: '严重', high: '高危', medium: '中危', low: '低危', unknown: '未评级', note: '提示', missing: '查无此包', unseen: '版本未收录', young: '新发布的包', justOut: '刚发布的版本', deprecated: '已弃用', secret: '未查询', flaws: '{count} 个漏洞', flaw: '有漏洞',
    missingText: 'deps.dev 没有收录这个包。它可能不存在、不公开，或者刚刚发布。请核对名字。如果是不公开的包，可以加到插件设置的「不公开的包」里，以后就不再查询。', unseenText: 'deps.dev 收录了这个包，但还没有这个版本，很可能是刚发布的。', malwareText: '它已被举报为恶意包，请移除。如果已经安装过，这台电脑上的密钥和登录信息应视为已泄露。', youngText: '这个包首次发布还不到一个月。', justOutText: '这个版本是最近三天内发布的。有问题的版本大多在头几天被发现。', deprecatedText: '作者已声明不要再使用这个版本。', secretText: '它的名字可能不公开，所以没有查询。',
    published: '这个版本', first: '首次发布', licence: '许可', noLicence: '未注明', usedIn: '所在文件', brought: '被谁使用', replaced: '之前', page: '主页', sourceCode: '源代码', advisories: '漏洞公告', openPage: '{label}', noneKnown: '这个版本没有已知漏洞。', gone: '项目里已经没有这个包', back: '全部包', title: '{name} {version}',
    ask: '把下面这些包更新到没有已知漏洞的版本，运行测试，并告诉我哪些没能更新：', askRisk: '检查下面这些新加的包，告诉我是否真的需要、是否可信：', nothing: '没有需要修复的包。可以在侧边面板打开「依赖检查」检查这个项目。', status: '新增 {count} 个包', statusRisk: '{count} 个新包需留意', statusDetail: '这次改动新增的包：{names}',
  },
}
/** @typedef {keyof typeof TEXT.en} Word */
/** @typedef {(key: Word, values?: Record<string, string | number>) => string} Say */
/** @param {string} locale @returns {Say} */
const words =
  (locale) =>
  (key, values = {}) =>
    (locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))

/** @param {string} text @param {number} max */
const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}…`)
/** @param {string} text */
const unquote = (text) => text.trim().replace(/^(["'])(.*)\1$/, '$2')
/** Runs `work` on every item, a few at a time. @template T, R @param {T[]} items @param {number} width @param {(item: T) => Promise<R>} work @returns {Promise<R[]>} */
async function each(items, width, work) {
  /** @type {R[]} */
  const done = new Array(items.length)
  let next = 0
  const run = async () => {
    while (next < items.length) {
      const at = next++
      done[at] = await work(items[at])
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, run))
  return done
}
/** @param {string} id @returns {{ eco: Eco, name: string, version: string }} */
function partsOf(id) {
  const colon = id.indexOf(':')
  const at = id.lastIndexOf('@')
  return { eco: /** @type {Eco} */ (id.slice(0, colon)), name: id.slice(colon + 1, at), version: id.slice(at + 1) }
}

// ---- Versions

const EARLY = /^(dev|a|alpha|b|beta|c|rc|pre|preview|canary|next|nightly|snapshot|m|milestone|cr|incubating)$/i
/** Orders versions of every registry well enough to tell which is newer. @param {string} one @param {string} two */
function compare(one, two) {
  const [a, b] = [one, two].map((text) => text.replace(/^v/i, '').replace(/\+.*$/, '').match(/\d+|[a-z]+/gi) ?? [])
  for (let at = 0; at < Math.max(a.length, b.length); at++) {
    const [x, y] = [a[at], b[at]]
    if (x === y) continue
    /** @param {string | undefined} part */
    const rank = (part) => (part === undefined ? 1 : /^\d/.test(part) ? 3 : EARLY.test(part) ? 0 : 2)
    if (x !== undefined && y !== undefined && rank(x) === 3 && rank(y) === 3) {
      const [m, n] = [x.replace(/^0+(?=\d)/, ''), y.replace(/^0+(?=\d)/, '')]
      if (m !== n) return m.length === n.length ? (m < n ? -1 : 1) : m.length - n.length
      continue
    }
    // `1.0` and `1.0.0` are the same version.
    if ((x === undefined && /^0+$/.test(y ?? '')) || (y === undefined && /^0+$/.test(x ?? ''))) continue
    if (rank(x) !== rank(y)) return rank(x) - rank(y)
    if (String(x).toLowerCase() !== String(y).toLowerCase()) return String(x).toLowerCase() < String(y).toLowerCase() ? -1 : 1
  }
  return 0
}
/** @param {string} from @param {string} to @returns {'major' | 'minor' | 'patch'} */
function stepOf(from, to) {
  const [a, b] = [from, to].map((text) => text.replace(/^v/i, '').split(/[.+-]/).map((part) => parseInt(part, 10) || 0))
  if (a[0] !== b[0]) return 'major'
  // Below 1.0 the second number is the one that breaks.
  if ((a[1] ?? 0) !== (b[1] ?? 0)) return a[0] === 0 ? 'major' : 'minor'
  return 'patch'
}

// ---- Lock files

/** @param {string | undefined} url The host a package comes from, or nothing when that is a public registry. */
function hostOf(url) {
  const host = /^(?:[a-z+]+:)?\/\/(?:[^/@]*@)?([^/:]+)/i.exec(url ?? '')?.[1]?.toLowerCase()
  return host && !PUBLIC.includes(host) ? host : undefined
}
/** @param {string} name */
const pyName = (name) => name.trim().toLowerCase().replace(/[-_.]+/g, '-')
/** Names in the header of a Python requirement: `Foo[bar]>=1 ; python_version > "3"`. @param {string} text */
const pyNeed = (text) => pyName(/^[\w.-]+/.exec(text.trim())?.[0] ?? '')
/** @param {any} value @returns {Record<string, any>} */
const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})
/** Of a package.json: everything it asks for. @param {any} manifest @returns {Record<string, string>} */
const wants = (manifest) => ({ ...obj(manifest?.optionalDependencies), ...obj(manifest?.devDependencies), ...obj(manifest?.dependencies) })
/** Joins packages found several times. @param {Found[]} list */
function joined(list) {
  /** @type {Map<string, Found>} */
  const all = new Map()
  for (const item of list) {
    if (!item.name || !/^v?\d/.test(item.version)) continue
    const key = `${item.name}@${item.version}`
    const had = all.get(key)
    if (!had) all.set(key, item)
    else {
      had.direct = had.direct || item.direct
      had.needs = [...new Set([...had.needs, ...item.needs])]
      if (!item.host) delete had.host
    }
  }
  return [...all.values()]
}

/** @param {string} text @param {any[]} manifests @returns {Found[]} */
function npmLock(text, manifests) {
  const lock = JSON.parse(text)
  if (!lock.packages) return npmOldLock(lock, manifests)
  /** @type {Record<string, any>} */
  const all = lock.packages
  /** @param {string} path */
  const nameAt = (path) => all[path].name ?? path.slice(path.lastIndexOf('node_modules/') + 13)
  /** Where Node finds `name` from the folder `from`. @param {string} from @param {string} name */
  const resolve = (from, name) => {
    for (let base = from; ; ) {
      const path = `${base ? `${base}/` : ''}node_modules/${name}`
      if (all[path]) return path
      if (!base) return null
      const up = base.lastIndexOf('/node_modules/')
      base = up < 0 ? '' : base.slice(0, up)
    }
  }
  /** @type {Set<string>} */
  const direct = new Set()
  for (const [path, entry] of Object.entries(all)) {
    if (/(^|\/)node_modules\//.test(path)) continue
    for (const name of Object.keys(wants(entry))) direct.add(resolve(path, name) ?? '')
  }
  return Object.entries(all).flatMap(([path, entry]) => {
    if (!/(^|\/)node_modules\//.test(path) || entry.link || !entry.version || /^(git|file)/.test(entry.resolved ?? '')) return []
    const needs = Object.keys({ ...obj(entry.dependencies), ...obj(entry.optionalDependencies) }).flatMap((name) => {
      const to = resolve(path, name)
      return to && all[to].version ? [`${nameAt(to)}@${all[to].version}`] : []
    })
    return [{ name: nameAt(path), version: entry.version, direct: direct.has(path), needs, host: hostOf(entry.resolved) }]
  })
}
/** The first format, which nests what it cannot share. @param {any} lock @param {any[]} manifests @returns {Found[]} */
function npmOldLock(lock, manifests) {
  const asked = new Set(manifests.flatMap((manifest) => Object.keys(wants(manifest))))
  /** @type {Found[]} */
  const list = []
  /** @param {Record<string, any>} level @param {Record<string, any>[]} above */
  const walk = (level, above) => {
    for (const [name, entry] of Object.entries(level)) {
      const inside = obj(entry.dependencies)
      const scopes = [inside, level, ...above]
      if (!/^(git|file|http)/.test(entry.version ?? 'git')) {
        const needs = Object.keys(obj(entry.requires)).flatMap((need) => {
          const to = scopes.find((scope) => scope[need])?.[need]
          return to ? [`${need}@${to.version}`] : []
        })
        list.push({ name, version: entry.version, direct: above.length === 0 && asked.has(name), needs, host: hostOf(entry.resolved) })
      }
      walk(inside, [level, ...above])
    }
  }
  walk(obj(lock.dependencies), [])
  return list
}

/** @param {string} text @returns {Found[]} */
function pnpmLock(text) {
  const old = Number(/^lockfileVersion:\s*['"]?([\d.]+)/m.exec(text)?.[1] ?? 9) < 6
  /** A package as pnpm names it, without the peers it was put together with. @param {string} key @returns {[string, string] | null} */
  const named = (key) => {
    const bare = key.replace(/\(.*$/, '').replace(/^\//, '')
    const match = old ? /^(@[^/]+\/[^/]+|[^@/][^/]*)\/(\d[^_/]*)/.exec(bare) : /^(@[^/]+\/[^@]+|[^@/][^@]*)@(\d[^/]*)$/.exec(bare)
    return match && [match[1], match[2]]
  }
  /** @param {string} name @param {string} value */
  const needed = (name, value) => {
    const version = unquote(value)
    if (/^\d/.test(version)) return `${name}@${version.replace(/[(_].*$/, '')}`
    return named(version)?.join('@') ?? null
  }
  /** @type {Map<string, Found>} */
  const all = new Map()
  /** @type {Set<string>} */
  const direct = new Set()
  let section = ''
  let group = ''
  let name = ''
  /** @type {Found | null} */
  let current = null
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    const colon = /^((?:'[^']*'|"[^"]*"|[^:]|:(?! |$))+):(?: (.*))?$/.exec(line.trim())
    if (!colon) continue
    const [key, value] = [unquote(colon[1]), colon[2] ?? '']
    if (indent === 0) {
      section = key
      group = ''
      current = null
    } else if (section === 'packages' || section === 'snapshots') {
      if (indent === 2) {
        const parts = named(key)
        const id = parts?.join('@') ?? ''
        current = parts && (all.get(id) ?? { name: parts[0], version: parts[1], direct: false, needs: [] })
        if (current) all.set(id, current)
        group = ''
      } else if (indent === 4) {
        group = value ? '' : key
        const tarball = key === 'resolution' && /tarball: ([^,}\s]+)/.exec(value)?.[1]
        if (current && tarball) current.host = hostOf(unquote(tarball))
      } else if (indent === 6 && current && (group === 'dependencies' || group === 'optionalDependencies')) {
        const need = needed(key, value)
        if (need) current.needs.push(need)
      }
    } else {
      // Below `importers` everything is one project deeper than in a file of a single project.
      const depth = section === 'importers' ? indent - 4 : indent
      if (section !== 'importers') group = section
      else if (indent === 4) group = key
      if (!/^(dependencies|devDependencies|optionalDependencies)$/.test(group) || depth < 2) continue
      if (depth === 2) name = key
      const need = depth === 2 && value ? needed(key, value) : depth === 4 && key === 'version' ? needed(name, value) : null
      if (need) direct.add(need)
    }
  }
  for (const id of direct) if (all.has(id)) /** @type {Found} */ (all.get(id)).direct = true
  return [...all.values()]
}

/** Both kinds of yarn.lock. @param {string} text @param {any[]} manifests @returns {Found[]} */
function yarnLock(text, manifests) {
  /** @typedef {{ asks: string[], version: string, resolution: string, resolved: string, needs: [string, string][] }} Block */
  /** @type {Block[]} */
  const blocks = []
  let inside = ''
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    if (indent === 0) {
      blocks.push({ asks: unquote(line.trim().replace(/:$/, '')).split(/"?, "?/), version: '', resolution: '', resolved: '', needs: [] })
      continue
    }
    const match = /^("[^"]+"|[^\s:]+):?(?:\s+(.*))?$/.exec(line.trim())
    const block = blocks[blocks.length - 1]
    if (!match || !block) continue
    const [key, value] = [unquote(match[1]), unquote(match[2] ?? '')]
    if (indent === 2) {
      inside = value ? '' : key
      if (key === 'version' || key === 'resolution' || key === 'resolved') block[key] = value
    } else if (indent === 4 && (inside === 'dependencies' || inside === 'optionalDependencies')) block.needs.push([key, value])
  }
  /** @type {Map<string, Block>} */
  const byAsk = new Map()
  for (const block of blocks) for (const ask of block.asks) byAsk.set(ask, block)
  /** @param {Block} block */
  const nameOf = (block) => {
    const ask = block.resolution || block.asks[0]
    return /^(?:@[^/]+\/)?[^@]+@npm:((?:@[^/]+\/)?[^@]+)@/.exec(ask)?.[1] ?? /^((?:@[^/]+\/)?[^@]+)@/.exec(ask)?.[1] ?? ''
  }
  /** @param {[string, string]} need */
  const find = ([name, range]) => byAsk.get(`${name}@${range}`) ?? byAsk.get(`${name}@npm:${range}`)
  /** @param {Block | undefined} block */
  const key = (block) => (block ? [`${nameOf(block)}@${block.version}`] : [])
  const own = blocks.filter((block) => /@workspace:/.test(block.resolution))
  const direct = new Set([...own.flatMap((block) => block.needs), ...manifests.flatMap((manifest) => Object.entries(wants(manifest)))].flatMap((need) => key(find(need))))
  return blocks
    // What is linked from a folder may have the name of somebody else's package.
    .filter((block) => (block.resolution ? /@npm:/.test(block.resolution) : /^https?:/.test(block.resolved || 'https:') && !block.asks.some((ask) => /@(link|file|portal|workspace|git[+\w]*|https?|patch):/.test(ask) && !/@npm:/.test(ask))))
    .map((block) => ({ name: nameOf(block), version: block.version, direct: direct.has(key(block)[0]), needs: block.needs.flatMap((need) => key(find(need))), host: hostOf(block.resolved) }))
}

/** @param {string} text @returns {Found[]} */
function bunLock(text) {
  const lock = JSON.parse(text.replace(/,(\s*[}\]])/g, '$1'))
  /** @type {Record<string, any[]>} */
  const all = obj(lock.packages)
  /** @param {string} id @returns {[string, string]} */
  const split = (id) => [id.slice(0, id.lastIndexOf('@')), id.slice(id.lastIndexOf('@') + 1)]
  /** @param {string} from @param {string} name */
  const resolve = (from, name) => {
    const path = from.match(/@[^/]+\/[^/]+|[^/]+/g) ?? []
    for (let depth = path.length; depth >= 0; depth--) {
      const key = [...path.slice(0, depth), name].join('/')
      if (all[key]) return key
    }
    return null
  }
  const direct = new Set(Object.values(obj(lock.workspaces)).flatMap((space) => Object.keys(wants(space)).map((name) => resolve(space.name ?? '', name))))
  return Object.entries(all).map(([key, [id, registry, info]]) => {
    const [name, version] = split(String(id))
    const about = obj(typeof registry === 'string' ? info : registry)
    const needs = Object.keys({ ...obj(about.dependencies), ...obj(about.optionalDependencies) }).flatMap((need) => {
      const to = resolve(key, need)
      return to ? [split(String(all[to][0])).join('@')] : []
    })
    return { name, version, direct: direct.has(key), needs, host: typeof registry === 'string' ? hostOf(registry) : undefined }
  })
}

/** The `[[package]]` entries of a lock file in TOML: their values as they are written, by section. @param {string} text */
function tomlPackages(text) {
  /** @type {Record<string, Record<string, string>>[]} */
  const list = []
  /** @type {Record<string, string> | null} */
  let section = null
  let open = ''
  for (const line of text.split('\n')) {
    if (open && section) {
      section[open] += `\n${line}`
      if (/^\s*\]\s*$/.test(line)) open = ''
      continue
    }
    const header = /^\[(\[?)([^\]]+)\]/.exec(line)
    if (header) {
      if (header[1] && header[2] === 'package') list.push({ '': (section = {}) })
      else if (header[2].startsWith('package.') && list.length) section = list[list.length - 1][header[2].slice(8)] ??= {}
      else section = null
      continue
    }
    const pair = section && /^("[^"]+"|[\w.-]+)\s*=\s*(.*)$/.exec(line)
    if (!pair || !section) continue
    const key = unquote(pair[1])
    section[key] = pair[2]
    if (/^\[\s*$/.test(pair[2])) open = key
  }
  return list
}
/** @param {string | undefined} text The texts in an array. */
const strings = (text) => [...(text ?? '').matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((match) => match[1] ?? match[2])

/** @param {string} text @returns {Found[]} */
function cargoLock(text) {
  const list = tomlPackages(text).map(({ '': own }) => ({ name: unquote(own.name ?? ''), version: unquote(own.version ?? ''), source: unquote(own.source ?? ''), asks: strings(own.dependencies) }))
  /** @type {Map<string, string[]>} */
  const versions = new Map()
  for (const { name, version } of list) versions.set(name, [...(versions.get(name) ?? []), version])
  /** @param {string} ask `name`, or `name version` when there are several. */
  const key = (ask) => {
    const [name, version] = ask.split(' ')
    return `${name}@${version ?? versions.get(name)?.[0]}`
  }
  const direct = new Set(list.filter((item) => !item.source).flatMap((item) => item.asks.map(key)))
  return list
    .filter((item) => /^(registry|sparse)\+/.test(item.source))
    .map(({ name, version, source, asks }) => ({
      name, version, direct: direct.has(`${name}@${version}`), needs: asks.map(key),
      host: /^registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index/.test(source) ? undefined : hostOf(source.replace(/^(registry|sparse)\+/, '')),
    }))
}

/** @param {string} text @returns {Found[]} */
function uvLock(text) {
  const list = tomlPackages(text).map((entry) => {
    const all = [entry[''].dependencies, ...Object.values(entry['optional-dependencies'] ?? {}), ...Object.values(entry['dev-dependencies'] ?? {})]
    const asks = all.flatMap((part) => [...(part ?? '').matchAll(/\{ name = "([^"]+)"(?:, version = "([^"]+)")?/g)].map((match) => ({ name: match[1], version: match[2] })))
    return { name: unquote(entry[''].name ?? ''), version: unquote(entry[''].version ?? ''), source: entry[''].source ?? '', asks }
  })
  const version = new Map(list.map((item) => [item.name, item.version]))
  /** @param {{ name: string, version?: string }} ask */
  const key = (ask) => `${ask.name}@${ask.version ?? version.get(ask.name)}`
  const direct = new Set(list.filter((item) => /^\{ (virtual|editable|directory) =/.test(item.source)).flatMap((item) => item.asks.map(key)))
  return list
    .filter((item) => /^\{ registry =/.test(item.source))
    .map((item) => ({ name: item.name, version: item.version, direct: direct.has(key(item)), needs: item.asks.map(key), host: hostOf(strings(item.source)[0]) }))
}

/** poetry.lock and pdm.lock. @param {string} text @param {string} project The pyproject.toml beside it. @returns {Found[]} */
function pythonLock(text, project) {
  const asked = project ? pyprojectNames(project) : null
  const list = tomlPackages(text).filter((entry) => !/"(git|directory|file)"/.test(entry.source?.type ?? '') && !entry[''].git && !entry[''].path)
  const version = new Map(list.map((entry) => [pyName(unquote(entry[''].name ?? '')), unquote(entry[''].version ?? '')]))
  return list.map((entry) => {
    const name = pyName(unquote(entry[''].name ?? ''))
    const needs = [...Object.keys(entry.dependencies ?? {}).map(pyName), ...strings(entry[''].dependencies).map(pyNeed)]
    return { name, version: version.get(name) ?? '', direct: asked && asked.has(name), needs: needs.filter((need) => version.has(need)).map((need) => `${need}@${version.get(need)}`), host: entry.source?.type === '"url"' ? undefined : hostOf(unquote(entry.source?.url ?? '')) }
  })
}
/** @param {string} text What a pyproject.toml asks for. */
function pyprojectNames(text) {
  /** @type {Set<string>} */
  const names = new Set()
  let section = ''
  /** Inside an array that began on a line above. */
  let open = false
  for (const line of text.split('\n')) {
    const header = /^\[+([^\]]+)\]+\s*(#.*)?$/.exec(line)
    if (header && !open) {
      section = header[1]
      continue
    }
    const lists = section === 'project.optional-dependencies' || section === 'dependency-groups' || section === 'tool.pdm.dev-dependencies'
    if (open || lists || (section === 'project' && /^dependencies\s*=/.test(line))) {
      /** @type {string} */
      const value = open ? line : line.slice(line.indexOf('=') + 1)
      for (const need of strings(value)) names.add(pyNeed(need))
      /** @type {string} */
      const rest = value.replace(/"[^"]*"|'[^']*'/g, '')
      open = (open || rest.includes('[')) && !rest.includes(']')
    } else if (/^tool\.poetry\.(group\.[^.]+\.)?(dev-)?dependencies$/.test(section)) {
      const key = /^("[^"]+"|[\w.-]+)\s*=/.exec(line)?.[1]
      if (key) names.add(pyName(unquote(key)))
    }
  }
  return names
}
/** @param {string} text @param {string} file The Pipfile beside it. @returns {Found[]} */
function pipenvLock(text, file) {
  const lock = JSON.parse(text)
  const asked = file && new Set([...file.replace(/^[\s\S]*?(?=^\[(dev-)?packages\])/m, '').matchAll(/^("[^"]+"|[\w.-]+)\s*=/gm)].map((match) => pyName(unquote(match[1]))))
  return ['default', 'develop'].flatMap((part) =>
    Object.entries(obj(lock[part])).map(([name, entry]) => ({ name: pyName(name), version: String(entry.version ?? '').replace(/^==/, ''), direct: asked ? asked.has(pyName(name)) : null, needs: [] })),
  )
}
/** @param {string} text @returns {Found[]} */
function requirements(text) {
  // pip-compile writes below each package what brought it in.
  const compiled = /^\s*#\s*via\b/m.test(text)
  const index = hostOf(/^\s*(?:-i|--index-url)[\s=]+(\S+)/m.exec(text)?.[1])
  /** @type {(Found & { by: string[] })[]} */
  const list = []
  for (const line of text.split('\n')) {
    const match = /^([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*===?\s*([^\s;,#\\]+)/.exec(line)
    if (match) list.push({ name: pyName(match[1]), version: match[2], direct: !compiled, needs: [], by: [], host: index })
    const by = compiled && list.length && /^\s+#\s*(?:via\b)?\s*(.*)$/.exec(line)?.[1]
    if (by) list[list.length - 1].by.push(...by.split(',').map((part) => part.trim()).filter(Boolean))
  }
  const found = new Map(list.map((item) => [item.name, item]))
  for (const item of list) {
    for (const by of item.by) {
      const parent = found.get(pyNeed(by))
      if (/^-r|\.(in|toml|cfg|py)\b/.test(by) || !parent) item.direct = true
      else parent.needs.push(`${item.name}@${item.version}`)
    }
  }
  return list.map(({ by: _by, ...item }) => item)
}

/** @param {string} text @returns {Found[]} */
function goMod(text) {
  /** @type {Map<string, [string, string] | null>} */
  const replaced = new Map()
  for (const match of text.matchAll(/^\s*(?:replace\s+)?(\S+)(?:\s+v\S+)?\s+=>\s+(\S+)(?:\s+(v\S+))?/gm)) replaced.set(match[1], match[3] ? [match[2], match[3]] : null)
  /** @type {Found[]} */
  const list = []
  let block = ''
  for (const line of text.split('\n')) {
    const start = /^(\w+)\s*\(/.exec(line)
    if (start) block = start[1]
    else if (/^\)/.test(line)) block = ''
    const match = /^\s*(require\s+)?([\w.~-]+\.[\w.~/-]+)\s+(v\S+)(.*)$/.exec(line)
    if (!match || (!match[1] && block !== 'require')) continue
    const other = replaced.get(match[2])
    if (other === null) continue
    const [name, version] = other ?? [match[2], match[3]]
    list.push({ name, version: version.slice(1), direct: !/\/\/\s*indirect/.test(match[4]), needs: [] })
  }
  return list
}

/** @param {string} text @returns {Found[]} */
function gemLock(text) {
  /** @type {{ name: string, version: string, asks: string[], own: boolean, host?: string }[]} */
  const list = []
  /** @type {Set<string>} */
  const direct = new Set()
  let section = ''
  /** @type {string | undefined} */
  let host
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) section = line.trim()
    const remote = /^ {2}remote: (.*)$/.exec(line)
    if (remote) host = hostOf(remote[1])
    const spec = /^ {4}(\S+) \(([^)]+)\)$/.exec(line)
    if (spec && /^(GEM|GIT|PATH)$/.test(section)) list.push({ name: spec[1], version: spec[2].replace(/-(x86|x64|arm|aarch|java|universal|mingw|mswin|musl).*$/, ''), asks: [], own: section !== 'GEM', host })
    const ask = /^ {6}(\S+)/.exec(line)
    if (ask && list.length) list[list.length - 1].asks.push(ask[1])
    if (section === 'DEPENDENCIES' && /^ {2}\S/.test(line)) direct.add(line.trim().split(' ')[0].replace(/!$/, ''))
  }
  const version = new Map(list.map((item) => [item.name, item.version]))
  for (const item of list) if (item.own) for (const ask of item.asks) direct.add(ask)
  return list.filter((item) => !item.own).map((item) => ({ name: item.name, version: item.version, direct: direct.has(item.name), needs: item.asks.filter((ask) => version.has(ask)).map((ask) => `${ask}@${version.get(ask)}`), host: item.host }))
}
/** @param {string} text @param {any} manifest The composer.json beside it. @returns {Found[]} */
function composerLock(text, manifest) {
  const lock = JSON.parse(text)
  const list = [...(lock.packages ?? []), ...(lock['packages-dev'] ?? [])].filter((item) => item.dist?.type !== 'path')
  const asked = manifest && new Set(Object.keys({ ...obj(manifest.require), ...obj(manifest['require-dev']) }).map((name) => name.toLowerCase()))
  /** @param {string} version */
  const bare = (version) => version.replace(/^v(?=\d)/, '')
  const versions = new Map(list.map((item) => [item.name.toLowerCase(), bare(item.version)]))
  return list.map((item) => ({
    name: item.name.toLowerCase(), version: bare(item.version), direct: asked ? asked.has(item.name.toLowerCase()) : null,
    needs: Object.keys(obj(item.require)).map((name) => name.toLowerCase()).filter((name) => versions.has(name)).map((name) => `${name}@${versions.get(name)}`),
    host: hostOf(item['notification-url']) ?? (item['notification-url'] ? undefined : hostOf(item.dist?.url ?? item.source?.url)),
  }))
}
/** @param {string} text @returns {Found[]} */
function nugetLock(text) {
  return Object.values(obj(JSON.parse(text).dependencies)).flatMap((framework) =>
    Object.entries(obj(framework)).filter(([, entry]) => entry.type !== 'Project').map(([name, entry]) => ({
      name, version: String(entry.resolved ?? ''), direct: entry.type === 'Direct',
      needs: Object.keys(obj(entry.dependencies)).filter((need) => framework[need]).map((need) => `${need}@${framework[need].resolved}`),
    })),
  )
}
/** @param {string} text @returns {Found[]} */
function pubLock(text) {
  return text.split(/\n(?= {2}\S)/).flatMap((block) => {
    const name = /^ {2}"?([\w.]+)"?:/.exec(block)?.[1]
    const [version, source, kind, url] = [/^ {4}version: (.*)$/m, /^ {4}source: (.*)$/m, /^ {4}dependency: (.*)$/m, /^ {6}url: (.*)$/m].map((pattern) => unquote(pattern.exec(block)?.[1] ?? ''))
    return name && source === 'hosted' ? [{ name, version, direct: kind.startsWith('direct'), needs: [], host: hostOf(url) }] : []
  })
}
/** @param {string} text @returns {Found[]} */
const gradleLock = (text) => [...text.matchAll(/^([\w.-]+:[\w.-]+):([^=\s]+)=/gm)].map((match) => ({ name: match[1], version: match[2], direct: null, needs: [] }))

/** What reads each lock file, with the text of a file beside it. @type {[RegExp, Eco, string | null, (text: string, beside: string, manifests: any[]) => Found[]][]} */
const LOCKS = [
  [/^(package-lock|npm-shrinkwrap)\.json$/, 'npm', 'package.json', (text, _beside, manifests) => npmLock(text, manifests)],
  [/^pnpm-lock\.yaml$/, 'npm', null, (text) => pnpmLock(text)],
  [/^yarn\.lock$/, 'npm', 'package.json', (text, _beside, manifests) => yarnLock(text, manifests)],
  [/^bun\.lock$/, 'npm', null, (text) => bunLock(text)],
  [/^uv\.lock$/, 'pypi', null, (text) => uvLock(text)],
  [/^(poetry|pdm)\.lock$/, 'pypi', 'pyproject.toml', (text, beside) => pythonLock(text, beside)],
  [/^Pipfile\.lock$/, 'pypi', 'Pipfile', (text, beside) => pipenvLock(text, beside)],
  [/^requirements([-_.][\w.-]+)?\.txt$/, 'pypi', null, (text) => requirements(text)],
  [/^Cargo\.lock$/, 'cargo', null, (text) => cargoLock(text)],
  [/^go\.mod$/, 'go', null, (text) => goMod(text)],
  [/^Gemfile\.lock$/, 'gem', null, (text) => gemLock(text)],
  [/^composer\.lock$/, 'php', 'composer.json', (text, beside) => composerLock(text, beside ? JSON.parse(beside) : null)],
  [/^packages\.lock\.json$/, 'nuget', null, (text) => nugetLock(text)],
  [/^pubspec\.lock$/, 'pub', null, (text) => pubLock(text)],
  [/^gradle\.lockfile$/, 'maven', null, (text) => gradleLock(text)],
]
/** Each finds some of the names above. */
const SEARCHES = ['lock.json', 'lock.yaml', '.lock', 'lockfile', 'shrinkwrap', 'requirements', 'go.mod']
/** Lock files in these belong to tests, examples of other projects, or packages themselves. */
const ASIDE = /(^|\/)(node_modules|vendor|fixtures?|__fixtures__|testdata|test-data|site-packages|\.venv|Pods)\//

/** @param {string} path */
const baseOf = (path) => path.slice(path.lastIndexOf('/') + 1)
/** @param {string} path */
const kindOf = (path) => LOCKS.find(([pattern]) => pattern.test(baseOf(path)))
/** @param {string} path */
const folderOf = (path) => path.slice(0, path.lastIndexOf('/') + 1)

/** @param {Place} place @param {string} path */
async function read(place, path) {
  let text = ''
  let mark = ''
  for (let offset = /** @type {number | null} */ (0); offset !== null; ) {
    const part = await kettu.call('files.read', { ...place, path, offset, length: 524_288 })
    if (offset && part.version !== mark) return read(place, path)
    if (part.size > 12_000_000) throw new Error('This file is too large')
    mark = part.version
    text += part.text ?? ''
    offset = part.nextOffset
  }
  return { text, mark }
}
/** @param {Place} place @param {string} path */
const readOr = (place, path) => read(place, path).then(({ text }) => text, () => '')

/** @param {Place} place The paths of its lock files, those nearest to the top first. */
async function lockPaths(place) {
  const found = await Promise.all(SEARCHES.map((query) => kettu.call('files.search', { ...place, query, in: 'names', limit: 1000 })))
  const paths = [...new Set(found.flatMap(({ matches }) => matches.map((match) => match.path)))].filter((path) => kindOf(path) && !ASIDE.test(path))
  return paths.sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1)).slice(0, MOST_FILES)
}
/** What a lock file does not say itself. @param {Place} place @param {string} path */
async function besideOf(place, path) {
  const name = kindOf(path)?.[2]
  const beside = name ? await readOr(place, folderOf(path) + name) : ''
  if (name !== 'package.json') return { beside, manifests: [] }
  const texts = [beside]
  if (/"workspaces"/.test(beside)) {
    const { matches } = await kettu.call('files.search', { ...place, query: 'package.json', in: 'names', limit: 500 })
    const inside = matches.map((match) => match.path).filter((at) => baseOf(at) === 'package.json' && at.startsWith(folderOf(path)) && at !== `${folderOf(path)}package.json` && !ASIDE.test(at))
    texts.push(...(await each(inside.slice(0, 100), 8, (at) => readOr(place, at))))
  }
  return { beside, manifests: texts.flatMap((text) => parsed(text)) }
}
/** @param {string} text */
function parsed(text) {
  try {
    return [JSON.parse(text)]
  } catch {
    return []
  }
}
/** @param {string} path @param {string} text @param {{ beside: string, manifests: any[] }} around */
function parse(path, text, around) {
  const [, eco, , reader] = /** @type {NonNullable<ReturnType<typeof kindOf>>} */ (kindOf(path))
  return { eco, list: joined(text.trim() ? reader(text, around.beside, around.manifests) : []) }
}

/** Reads every lock file of a place. @param {Place} place @param {string[]} paths */
async function scan(place, paths) {
  /** @type {Map<string, Package>} */
  const all = new Map()
  const files = await each(paths, 4, async (path) => {
    const [, eco] = /** @type {NonNullable<ReturnType<typeof kindOf>>} */ (kindOf(path))
    /** @type {LockFile} */
    const file = { path, kind: baseOf(path), eco, count: 0, mark: '' }
    try {
      const { text, mark } = await read(place, path)
      file.mark = mark
      const { list } = parse(path, text, await besideOf(place, path))
      file.count = list.length
      for (const item of list) {
        const id = `${eco}:${item.name}@${item.version}`
        const had = all.get(id)
        const needs = item.needs.map((need) => `${eco}:${need}`)
        if (had) {
          had.files.push(path)
          had.direct = had.direct || item.direct
          had.needs = [...new Set([...had.needs, ...needs])]
        } else all.set(id, { ...item, id, eco, needs, files: [path] })
      }
    } catch (error) {
      file.failed = true
      console.error(`${path}: ${/** @type {Error} */ (error).message}`)
    }
    return file
  })
  return { files, all }
}

/** For each package the shortest way to it from one the project asks for. @param {Map<string, Package>} all */
function ways(all) {
  /** @type {Map<string, string | null>} */
  const from = new Map()
  let level = [...all.values()].filter((item) => item.direct).map((item) => item.id)
  for (const id of level) from.set(id, null)
  while (level.length) {
    /** @type {string[]} */
    const next = []
    for (const id of level) {
      for (const need of all.get(id)?.needs ?? []) {
        if (from.has(need) || !all.has(need)) continue
        from.set(need, id)
        next.push(need)
      }
    }
    level = next
  }
  /** @param {string} id The names from the one asked for to the one that needs it. */
  return (id) => {
    /** @type {string[]} */
    const path = []
    for (let at = from.get(id); at; at = from.get(at)) path.unshift(partsOf(at).name)
    return path
  }
}

// ---- What Git says was here before

/** Undoes a patch: the text before it, from the one after it. @param {string} after @param {string} patch */
function undo(after, patch) {
  const lines = after.split('\n')
  /** @type {string[]} */
  const before = []
  let at = 0
  let inside = false
  for (const line of patch.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      const start = Number(hunk[1]) - (hunk[2] === '0' ? 0 : 1)
      before.push(...lines.slice(at, start))
      at = start
      inside = true
    } else if (inside && line.startsWith('-')) before.push(line.slice(1))
    else if (inside && line.startsWith('+')) at++
    else if (inside && line.startsWith(' ')) before.push(lines[at++])
  }
  return [...before, ...lines.slice(at)].join('\n')
}

/** Which files each commit changed; a commit never changes. @type {Map<string, Promise<{ path: string, oldPath: string | null }[]>>} */
const commitFiles = new Map()
/** @param {Place} place @param {string} commit */
function filesOf(place, commit) {
  const known = commitFiles.get(commit)
  if (known) return known
  const asked = kettu.call('git.changes', { ...place, commit, limit: 2000 }).then(({ files }) => files.filter((file) => kindOf(file.path) || baseOf(file.path) === 'package.json').map(({ path, oldPath }) => ({ path, oldPath })))
  commitFiles.set(commit, asked)
  asked.catch(() => commitFiles.delete(commit))
  if (commitFiles.size > 500) commitFiles.delete(/** @type {string} */ (commitFiles.keys().next().value))
  return asked
}
/** Tells what a file held where this branch began. @param {Place} place */
async function history(place) {
  const status = await kettu.call('git.status', place).catch(() => null)
  if (!status) return null
  const ahead = Math.min(status.base?.ahead ?? status.upstream?.ahead ?? 0, 60)
  /** This branch's own commits, the oldest first. @type {string[]} */
  const own = []
  if (ahead && status.commit) {
    const { commits } = await kettu.call('git.log', { ...place, limit: 200 })
    const known = new Map(commits.map((commit) => [commit.commit, commit.parents[0]]))
    for (let at = /** @type {string | undefined} */ (status.commit); at && known.has(at) && own.length < ahead; at = known.get(at)) own.unshift(at)
  }
  const [open, ...past] = await Promise.all([kettu.call('git.changes', { ...place, limit: 2000 }).then(({ files }) => files), ...own.map((commit) => filesOf(place, commit))])
  const top = status.folder ? `${status.folder}/` : ''
  /** @param {string} path @returns {Promise<{ kind: 'same' | 'first' | 'large' } | { kind: 'changed', before: string } | { kind: 'patch', patch: string, more: boolean }>} */
  return async (path) => {
    const name = top + path
    const first = past.findIndex((files) => files.some((file) => file.path === name))
    const file = (first < 0 ? open : past[first]).find((one) => one.path === name)
    if (!file) return { kind: 'same' }
    const diff = await kettu.call('git.diff', { ...place, path: name, ...(file.oldPath ? { oldPath: file.oldPath } : {}), ...(first < 0 ? {} : { commit: own[first] }) })
    if (diff.before !== null) return { kind: 'changed', before: diff.before }
    if (!diff.tooLarge) return { kind: 'first' }
    // A patch leads back only from the text it was made for, which is there when nothing came after it.
    const later = first >= 0 && (open.some((one) => one.path === name) || past.slice(first + 1).some((files) => files.some((one) => one.path === name)))
    return diff.patch ? { kind: 'patch', patch: diff.patch, more: later } : { kind: 'large' }
  }
}

/** Which packages this branch and what is not committed brought. @param {Place} place @param {string[]} paths @param {Map<string, Package>} all */
async function freshOf(place, paths, all) {
  const past = await history(place).catch(() => null)
  if (!past) return { change: /** @type {Change} */ ('none'), ids: /** @type {Map<string, string[]>} */ (new Map()) }
  /** By id: the versions it takes the place of. @type {Map<string, string[]>} */
  const ids = new Map()
  /** @type {Set<Change>} */
  const seen = new Set()
  for (const path of paths) {
    const now = [...all.values()].filter((item) => item.files.includes(path))
    const was = await past(path)
    /** @type {string | null} */
    let before = was.kind === 'changed' ? was.before : null
    if (was.kind === 'patch' && !was.more) before = undo((await read(place, path)).text, was.patch)
    if (before !== null) {
      seen.add('changed')
      const { eco, list } = parse(path, before, { beside: '', manifests: [] })
      const had = new Set(list.map((item) => `${eco}:${item.name}@${item.version}`))
      const left = new Set(now.map((item) => item.id))
      for (const item of now) {
        if (had.has(item.id)) continue
        ids.set(item.id, list.filter((one) => one.name === item.name && !left.has(`${eco}:${one.name}@${one.version}`)).map((one) => one.version))
      }
    } else if (was.kind === 'first') {
      seen.add('first')
      for (const item of now) if (item.direct !== false) ids.set(item.id, [])
    } else if (was.kind !== 'same') {
      seen.add('large')
      const manifest = await past(`${folderOf(path)}package.json`)
      if (manifest.kind !== 'changed') continue
      const [had] = parsed(manifest.before).map(wants)
      const [has] = parsed(await readOr(place, `${folderOf(path)}package.json`)).map(wants)
      for (const item of now) if (item.direct && has?.[item.name] && has[item.name] !== had?.[item.name]) ids.set(item.id, [])
    }
  }
  const change = /** @type {Change[]} */ (['large', 'changed', 'first']).find((kind) => seen.has(kind)) ?? 'same'
  return { change, ids }
}

// ---- What the two services know

/** @param {string} url @param {{ method?: 'POST', body?: string }} [init] @returns {Promise<any>} Null for what is not there. */
async function ask(url, init = {}) {
  const host = /** @type {RegExpExecArray} */ (/^https:\/\/([^/]+)/.exec(url))[1]
  for (let tries = 1; ; tries++) {
    try {
      const answer = await kettu.call('network.open', url, { ...init, headers: { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) }, timeoutMs: 20_000 })
      let text = ''
      for (;;) {
        const { data, done } = await kettu.call('network.read', answer.handle)
        text += data
        if (done) break
        if (text.length > 20_000_000) {
          await kettu.call('network.close', answer.handle)
          throw new Error(`${host} answered too much`)
        }
      }
      if (answer.status === 404) return null
      if (answer.status !== 200) throw new Error(`${host} answered ${answer.status}`)
      return JSON.parse(text)
    } catch (error) {
      if (tries === 2) throw error
    }
  }
}
/** @param {string} name @returns {Promise<Record<string, any>>} */
const stored = (name) => kettu.call('storage.get', name).then((kept) => /** @type {Record<string, any>} */ (kept ?? {}), () => ({}))
/** A cache kept in storage; the oldest entries leave first. @template T @param {string} name @param {number} most */
function cache(name, most) {
  /** @type {Promise<Record<string, T>> | null} */
  let loading = null
  let changed = false
  const all = () => (loading ??= stored(name))
  return {
    /** @param {string} key @returns {Promise<T | undefined>} */
    get: async (key) => (await all())[key],
    /** @param {string} key @param {T} value */
    async set(key, value) {
      const kept = await all()
      delete kept[key]
      kept[key] = value
      changed = true
    },
    async save() {
      if (!changed) return
      changed = false
      const kept = await all()
      for (const key of Object.keys(kept).slice(0, Math.max(0, Object.keys(kept).length - most))) delete kept[key]
      await kettu.call('storage.set', name, kept).catch((error) => console.error(`${name}: ${error.message}`))
    },
  }
}
const advisories = cache('advisories', 600)
const known = /** @type {ReturnType<typeof cache<Facts>>} */ (cache('packages', 1200))

/** @param {string} vector The base score of a CVSS 3 vector. */
function scoreOf(vector) {
  const part = Object.fromEntries(vector.split('/').map((piece) => piece.split(':')))
  const wide = part.S === 'C'
  /** @param {string} table @param {string} value */
  const pick = (table, value) => Number(new RegExp(`${value}([\\d.]+)`).exec(table)?.[1] ?? 0)
  const impact = 1 - ['C', 'I', 'A'].reduce((left, key) => left * (1 - pick('H0.56L0.22N0', part[key])), 1)
  const hurt = wide ? 7.52 * (impact - 0.029) - 3.25 * (impact - 0.02) ** 15 : 6.42 * impact
  const reach = 8.22 * pick('N0.85A0.62L0.55P0.2', part.AV) * pick('L0.77H0.44', part.AC) * pick(wide ? 'N0.85L0.68H0.5' : 'N0.85L0.62H0.27', part.PR) * pick('N0.85R0.62', part.UI)
  return hurt <= 0 ? 0 : Math.ceil(Math.min((wide ? 1.08 : 1) * (hurt + reach), 10) * 10 - 1e-6) / 10
}
/** @param {any} entry What OSV has on an advisory. @param {Eco} eco @param {string} name @param {string} modified @returns {Advisory} */
function digest(entry, eco, name, modified) {
  const own = (entry.affected ?? []).filter((/** @type {any} */ one) => one.package?.ecosystem?.split(':')[0] === ECOS[eco].osv && sameName(eco, one.package.name, name))
  const said = String(entry.database_specific?.severity ?? own[0]?.ecosystem_specific?.severity ?? own[0]?.database_specific?.severity ?? '').toLowerCase()
  const vector = (entry.severity ?? own[0]?.severity ?? []).find((/** @type {any} */ one) => one.type === 'CVSS_V3')?.score
  const score = vector ? scoreOf(vector) : 0
  /** @type {Severity} */
  const severity = entry.id.startsWith('MAL-') ? 'malware'
    : own[0]?.database_specific?.informational ? 'note'
      : /^(critical|high|low)$/.test(said) ? /** @type {Severity} */ (said)
        : /^(moderate|medium)$/.test(said) ? 'medium'
          : !score ? 'unknown' : score >= 9 ? 'critical' : score >= 7 ? 'high' : score >= 4 ? 'medium' : 'low'
  /** @type {Advisory['ranges']} */
  const ranges = []
  for (const range of own.flatMap((/** @type {any} */ one) => one.ranges ?? [])) {
    if (range.type === 'GIT') continue
    let since = '0'
    for (const event of range.events ?? []) {
      if (event.introduced !== undefined) ranges.push([(since = String(event.introduced)), null, null])
      else if (ranges.length && ranges[ranges.length - 1][0] === since) ranges[ranges.length - 1][event.fixed === undefined ? 2 : 1] = String(event.fixed ?? event.last_affected ?? '')
    }
  }
  const title = String(entry.summary || entry.details || entry.id).split('\n').find((line) => line.trim())?.trim() ?? entry.id
  return { modified, names: [entry.id, ...(entry.aliases ?? [])].map(String), title: clip(title.replace(/^#+\s*/, ''), 180), severity, ranges: ranges.slice(0, 40) }
}
/** @param {Eco} eco @param {string} one @param {string} two */
const sameName = (eco, one, two) => (eco === 'pypi' ? pyName(one) === pyName(two) : eco === 'nuget' || eco === 'php' ? one.toLowerCase() === two.toLowerCase() : one === two)
/** The first version after this one without the flaw. @param {Advisory} advisory @param {string} version */
function fixFor(advisory, version) {
  const fixes = advisory.ranges.filter(([from, fixed]) => fixed && compare(version, fixed) < 0 && (from === '0' || compare(from, version) <= 0)).map(([, fixed]) => /** @type {string} */ (fixed))
  return fixes.sort(compare)[0] ?? null
}
/** @type {Severity[]} */
const ORDER = ['malware', 'critical', 'high', 'medium', 'unknown', 'low', 'note']
/** @param {Flaw[]} flaws */
const worstOf = (flaws) => ORDER.find((severity) => flaws.some((flaw) => flaw.severity === severity))
/** @param {Flaw[]} flaws The version that has none of them, when each has one. */
const fixAll = (flaws) => (flaws.length && flaws.every((flaw) => flaw.fixed) ? flaws.map((flaw) => /** @type {string} */ (flaw.fixed)).sort(compare)[flaws.length - 1] : null)

/** The known vulnerabilities of packages, by id. @param {string[]} ids */
async function flawsOf(ids) {
  /** @type {Map<string, { id: string, modified: string }[]>} */
  const hits = new Map()
  /** @type {string | null} */
  let problem = null
  /** @type {{ id: string, token?: string }[]} */
  let queue = ids.map((id) => ({ id }))
  while (queue.length) {
    /** @type {{ id: string, token?: string }[][]} */
    const parts = []
    for (let at = 0; at < queue.length; at += 500) parts.push(queue.slice(at, at + 500))
    queue = []
    await each(parts, 4, async (part) => {
      const queries = part.map(({ id, token }) => {
        const { eco, name, version } = partsOf(id)
        return { package: { name, ecosystem: ECOS[eco].osv }, version, ...(token ? { page_token: token } : {}) }
      })
      try {
        const { results } = await ask('https://api.osv.dev/v1/querybatch', { method: 'POST', body: JSON.stringify({ queries }) })
        part.forEach(({ id }, at) => {
          const { vulns = [], next_page_token: token } = results[at] ?? {}
          if (vulns.length) hits.set(id, [...(hits.get(id) ?? []), ...vulns])
          if (token) queue.push({ id, token })
        })
      } catch (error) {
        problem = /** @type {Error} */ (error).message
      }
    })
  }
  const wanted = [...hits].flatMap(([id, list]) => list.map((hit) => ({ ...hit, on: id })))
  const cut = wanted.length > MOST_ADVISORIES * 4
  /** @type {Map<string, Promise<any>>} One request for each, also when it is about several packages. */
  const asked = new Map()
  /** @type {Map<string, Advisory[]>} */
  const found = new Map()
  await each(wanted.slice(0, MOST_ADVISORIES * 4), 8, async ({ id, modified, on }) => {
    const { eco, name } = partsOf(on)
    const key = `${id} ${eco}:${name}`
    let advisory = /** @type {Advisory | undefined} */ (await advisories.get(key))
    if (advisory?.modified !== modified) {
      try {
        if (!asked.has(id)) asked.set(id, ask(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`))
        const entry = await asked.get(id)
        if (entry && !entry.withdrawn) await advisories.set(key, (advisory = digest(entry, eco, name, modified)))
      } catch (error) {
        problem = /** @type {Error} */ (error).message
        advisory ??= { modified: '', names: [id], title: id, severity: 'unknown', ranges: [] }
      }
    }
    if (advisory) found.set(on, [...(found.get(on) ?? []), advisory])
  })
  await advisories.save()
  /** @type {Map<string, Flaw[]>} */
  const flaws = new Map()
  for (const [id, list] of found) flaws.set(id, together(list, partsOf(id).version))
  return { flaws, problem, cut }
}
/** The same flaw is often listed by several databases. @param {Advisory[]} list @param {string} version @returns {Flaw[]} */
function together(list, version) {
  /** @type {Advisory[][]} */
  const groups = []
  for (const advisory of [...list].sort((a, b) => Number(b.names[0].startsWith('GHSA')) - Number(a.names[0].startsWith('GHSA')))) {
    const group = groups.find((one) => one.some((other) => other.names.some((name) => advisory.names.includes(name))))
    if (group) group.push(advisory)
    else groups.push([advisory])
  }
  return groups
    .map((group) => {
      const names = group.flatMap((advisory) => advisory.names)
      const rated = group.map((advisory) => advisory.severity).filter((severity) => severity !== 'unknown')
      return {
        id: names[0], cve: names.find((name) => name.startsWith('CVE-')) ?? names[0], title: group[0].title,
        severity: ORDER.find((severity) => rated.some((one) => one === severity)) ?? 'unknown', fixed: group.map((advisory) => fixFor(advisory, version)).filter(Boolean).sort((a, b) => compare(/** @type {string} */ (a), /** @type {string} */ (b)))[0] ?? null,
      }
    })
    .sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || (a.cve < b.cve ? 1 : -1))
}

/** @param {any} value */
const timeOf = (value) => (Date.parse(value ?? '') > 0 ? Date.parse(value) : null)
/** When a package was published and what its latest version is. Without a version: of the latest. @param {Eco} eco @param {string} name @param {string} version @param {boolean} [short] Without the licence and the source code, which take a request more. @returns {Promise<Facts | null>} Null where deps.dev has nothing on this kind. */
async function factsOf(eco, name, version, short = false) {
  const system = ECOS[eco].deps
  if (!system) return null
  const key = `${eco}:${name}@${version}`
  const kept = await known.get(key)
  if (kept && Date.now() - kept.at < (kept.missing || kept.unseen ? HOUR : DAY) && (short || kept.licences)) return kept
  const base = `https://api.deps.dev/v3/systems/${system}/packages/${encodeURIComponent(name)}`
  /** @param {string} text */
  const theirs = (text) => (eco === 'go' ? `v${text}` : text)
  const whole = await ask(base)
  /** @type {Facts} */
  let facts = { at: Date.now(), missing: true }
  if (whole?.versions?.length) {
    /** @type {{ versionKey: { version: string }, publishedAt?: string, isDefault?: boolean, isDeprecated?: boolean }[]} */
    const versions = whole.versions
    const early = (/** @type {{ versionKey: { version: string } }} */ one) => (one.versionKey.version.replace(/\+.*$/, '').match(/[a-z]+/gi) ?? []).some((part) => EARLY.test(part))
    let latest = versions.find((one) => one.isDefault) ?? versions[versions.length - 1]
    // Some registries call a beta the latest one.
    if (early(latest)) latest = versions.filter((one) => !early(one)).sort((a, b) => compare(b.versionKey.version, a.versionKey.version))[0] ?? latest
    const used = version ? versions.find((one) => one.versionKey.version === theirs(version)) : latest
    const times = versions.map((one) => timeOf(one.publishedAt)).filter((time) => time !== null)
    const more = used && !short && (await ask(`${base}/versions/${encodeURIComponent(used.versionKey.version)}`).catch(() => null))
    facts = {
      at: Date.now(), latest: eco === 'go' ? latest.versionKey.version.replace(/^v/, '') : latest.versionKey.version, latestAt: timeOf(latest.publishedAt), first: times.length ? Math.min(...times) : null,
      ...(used ? { published: timeOf(used.publishedAt), deprecated: Boolean(used.isDeprecated) } : { unseen: true }),
      ...(short ? {} : { licences: (more?.licenses ?? []).slice(0, 5).map((/** @type {any} */ one) => clip(String(one), 60)) }),
      source: (more?.links ?? []).map((/** @type {any} */ link) => (link.label === 'SOURCE_REPO' ? /https?:\/\/[^\s)\]]+/.exec(String(link.url).replace(/^git\+/, '').replace(/\.git$/, ''))?.[0] : null)).find(Boolean) ?? '',
    }
  }
  await known.set(key, facts)
  return facts
}

/** Tells which packages nothing may be asked about. */
async function privacy() {
  const [text, others] = await Promise.all([kettu.call('settings.get', 'private'), kettu.call('settings.get', 'others')])
  const patterns = String(text ?? '').split(/[\s,]+/).filter(Boolean).map((line) => new RegExp(`^${line.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`))
  /** @param {{ name: string, host?: string }} item @returns {'hidden' | 'other' | null} */
  return (item) => (patterns.some((pattern) => pattern.test(item.name.toLowerCase())) ? 'hidden' : item.host && others !== true ? 'other' : null)
}

// ---- A check

/** @param {Place} place */
const keyOf = (place) => ('session' in place ? `s:${place.session}` : `p:${place.project}`)
/** Where a view is shown beside. @param {ViewContext | undefined} context @returns {Place | null} */
const placeOf = (context) => (context?.session ? { session: context.session.id } : context?.project ? { project: context.project.projectKey } : null)

/** The new packages with what is known of them. @param {Map<string, string[]>} ids @param {Map<string, Package>} all @param {Map<string, Flaw[]>} flaws @param {Awaited<ReturnType<typeof privacy>>} closed */
async function freshList(ids, all, flaws, closed) {
  const way = ways(all)
  const list = [...ids.keys()].map((id) => /** @type {Package} */ (all.get(id))).sort((a, b) => Number(Boolean(flaws.get(b.id)?.length)) - Number(Boolean(flaws.get(a.id)?.length)) || Number(b.direct === true) - Number(a.direct === true) || (a.id < b.id ? -1 : 1))
  /** @type {string | null} */
  let problem = null
  const items = await each(list.slice(0, MOST_FRESH), 8, async (item) => {
    const secret = closed(item) !== null
    const facts = secret ? null : await factsOf(item.eco, item.name, item.version, !item.direct).catch((error) => ((problem = error.message), null))
    return { id: item.id, direct: item.direct, via: way(item.id), from: ids.get(item.id) ?? [], facts, flaws: flaws.get(item.id) ?? [], ...(secret ? { secret } : {}) }
  })
  await known.save()
  // What is wrong with one shows only now. The order is else the one from above.
  /** @param {Fresh} item */
  const rank = (item) => (risks(item).some(({ tone }) => tone === 'danger') ? 0 : risks(item).length ? 1 : 2)
  return { items: items.sort((a, b) => rank(a) - rank(b)), more: Math.max(0, list.length - MOST_FRESH), problem }
}
/** @param {Fresh} item What the user should know of a new package, the worst first. @returns {{ word: Word, tone: ViewBadge['tone'], count?: number }[]} */
function risks(item) {
  const worst = worstOf(item.flaws)
  const now = Date.now()
  const { facts } = item
  /** @type {{ word: Word, tone: ViewBadge['tone'], count?: number }[]} */
  const list = []
  if (worst === 'malware') list.push({ word: 'malware', tone: 'danger' })
  else if (worst && worst !== 'note') list.push({ word: item.flaws.length > 1 ? 'flaws' : 'flaw', count: item.flaws.length, tone: worst === 'critical' || worst === 'high' ? 'danger' : 'warning' })
  if (facts?.missing) list.push({ word: 'missing', tone: 'warning' })
  if (facts?.unseen) list.push({ word: 'unseen', tone: 'warning' })
  if (facts?.first && now - facts.first < YOUNG) list.push({ word: 'young', tone: 'warning' })
  else if (facts?.published && now - facts.published < JUST_OUT) list.push({ word: 'justOut', tone: 'warning' })
  if (facts?.deprecated) list.push({ word: 'deprecated', tone: 'warning' })
  return list
}

/** @param {Place} place @returns {Promise<Report>} */
async function check(place) {
  const paths = await lockPaths(place)
  const { files, all } = await scan(place, paths)
  const closed = await privacy()
  const list = [...all.values()]
  const open = list.filter((item) => closed(item) === null)
  const others = list.filter((item) => closed(item) === 'other')
  const [{ flaws, problem, cut }, { change, ids }] = await Promise.all([flawsOf(open.map((item) => item.id)), freshOf(place, paths, all)])
  const fresh = await freshList(ids, all, flaws, closed)
  const way = ways(all)
  const bad = [...flaws].filter(([, found]) => found.length).map(([id, found]) => ({ id, direct: /** @type {Package} */ (all.get(id)).direct, via: way(id), flaws: found }))
  bad.sort((a, b) => ORDER.indexOf(worstOf(a.flaws) ?? 'note') - ORDER.indexOf(worstOf(b.flaws) ?? 'note') || Number(b.direct === true) - Number(a.direct === true) || (a.id < b.id ? -1 : 1))
  return {
    at: Date.now(), files, total: list.length, direct: list.filter((item) => item.direct).length, bad, fresh: { change, items: fresh.items, more: fresh.more },
    kept: { hidden: list.filter((item) => closed(item) === 'hidden').length, other: others.length, hosts: [...new Set(others.map((item) => item.host ?? ''))].slice(0, 3) },
    asked: open.filter((item) => item.direct && ECOS[item.eco].deps).map((item) => item.id), newer: null, problem: problem ?? fresh.problem ?? (cut ? 'cut' : null),
  }
}

/** The last reports, the newest last, by place. @type {Promise<Record<string, Report>> | null} */
let loadingReports = null
const reports = () => (loadingReports ??= stored('reports'))
/** @param {string} key @param {Report} report */
async function keep(key, report) {
  const all = await reports()
  delete all[key]
  all[key] = report
  // One value of the storage holds 1 MB.
  while (Object.keys(all).length > 1 && (Object.keys(all).length > 30 || JSON.stringify(all).length > 900_000)) delete all[Object.keys(all)[0]]
  await kettu.call('storage.set', 'reports', all).catch((error) => console.error(error.message))
}
/** What runs, by place. @type {Map<string, { since: number, promise: Promise<Report> }>} */
const running = new Map()
/** @type {Map<string, string>} */
const failed = new Map()
/** @param {Place} place */
function start(place) {
  const key = keyOf(place)
  const had = running.get(key)
  if (had) return had.promise
  const work = async () => {
    try {
      const report = await check(place)
      failed.delete(key)
      const before = (await reports())[key]
      if (before?.newer && before.asked.join() === report.asked.join()) report.newer = before.newer
      await keep(key, report)
      return report
    } catch (error) {
      failed.set(key, /** @type {Error} */ (error).message)
      throw error
    } finally {
      running.delete(key)
      await kettu.call('views.refresh', { view: 'dependencies' }).catch(() => null)
      if ('session' in place) await showItem(place.session).catch(() => null)
    }
  }
  const promise = work()
  running.set(key, { since: Date.now(), promise })
  return promise
}
/** Whether the lock files are still those of a report. @param {Place} place @param {Report} report */
async function current(place, report) {
  // One that found nothing or did not get through is tried again, though not at once: a view asks right after each check.
  const lasts = report.problem || !report.files.length ? MINUTE : FRESH_FOR
  if (Date.now() - report.at > lasts) return false
  const marks = await Promise.all(report.files.map((file) => kettu.call('files.read', { ...place, path: file.path, length: 4 }).then((part) => part.version, () => '')))
  return report.files.every((file, at) => file.mark === marks[at])
}

/** @param {Place} place */
async function lookNewer(place) {
  const key = keyOf(place)
  const report = (await reports())[key]
  if (!report) return
  let failures = 0
  const rows = await each(report.asked.slice(0, MOST_NEWER), 6, async (id) => {
    const { eco, name, version } = partsOf(id)
    const facts = await factsOf(eco, name, version).catch(() => null)
    if (!facts?.latest) failures++
    return facts?.latest && (facts.deprecated || compare(version, facts.latest) < 0) ? [{ id, latest: facts.latest, at: facts.latestAt ?? null, deprecated: Boolean(facts.deprecated) }] : []
  })
  await known.save()
  const latest = (await reports())[key]
  if (latest) await keep(key, { ...latest, newer: { at: Date.now(), rows: rows.flat(), failed: failures } })
}

// ---- What the user sees

/** @type {Record<Severity, NonNullable<ViewBadge['tone']>>} */
const TONES = { malware: 'danger', critical: 'danger', high: 'danger', medium: 'warning', low: 'neutral', unknown: 'neutral', note: 'neutral' }
/** Text of others in Markdown, without any of its signs. A backslash before a bracket would begin a formula. @param {string} text */
const plain = (text) => text.replace(/[\\`*_<>#|~!$]/g, '\\$&').replace(/\[/g, '&#91;').replace(/\]/g, '&#93;')
/** @param {string[]} via @param {boolean | null} direct @param {Say} say */
const wayText = (via, direct, say) => (direct ? say('itself') : via.length ? say('via', { path: via.length > 4 ? [via[0], '…', ...via.slice(-2)].join(' › ') : via.join(' › ') }) : '')
/** @param {string} id */
const titleOf = (id) => `${partsOf(id).name} ${partsOf(id).version}`
/** @param {number} time @param {string} locale */
const dayOf = (time, locale) => {
  const day = new Date(time)
  if (locale === 'zh-CN') return `${day.getFullYear()} 年 ${day.getMonth() + 1} 月`
  return `${'Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec'.split(',')[day.getMonth()]} ${day.getFullYear()}`
}

/** @param {Fresh} item @param {string} locale @returns {ViewRow} */
function freshRow(item, locale) {
  const say = words(locale)
  const { facts } = item
  const parts = [item.from.length ? `${say('replaced')} ${item.from.join(', ')}` : '', item.direct ? '' : wayText(item.via, null, say), facts?.licences?.join(', ') ?? '', facts?.first ? `${say('first')} ${dayOf(facts.first, locale)}` : '']
  const badges = risks(item).map(({ word, tone, count }) => ({ text: say(word, { count: count ?? 0 }), tone }))
  return { id: `new ${item.id}`.slice(0, 128), title: titleOf(item.id), subtitle: clip(parts.filter(Boolean).join(' · '), 300), icon: 'plus', badges: item.secret ? [{ text: say('secret') }] : badges.slice(0, 3), actions: [openPackage(item.id, say)] }
}
/** @param {Bad} item @param {string} locale @returns {ViewRow} */
function badRow(item, locale) {
  const say = words(locale)
  const worst = worstOf(item.flaws) ?? 'unknown'
  const fix = fixAll(item.flaws)
  const [first, ...rest] = item.flaws
  const title = rest.length ? say('more', { title: clip(first.title, 160), count: rest.length }) : clip(first.title, 200)
  const line = [worst === 'malware' ? '' : fix ? say('fixedIn', { version: fix }) : say('noFix'), item.direct ? '' : wayText(item.via, null, say)].filter(Boolean).join(' · ')
  return { id: `bad ${item.id}`.slice(0, 128), title: titleOf(item.id), subtitle: clip([line, title].filter(Boolean).join('\n'), 300), icon: 'alert', badges: [{ text: say(worst), tone: TONES[worst] }], actions: [openPackage(item.id, say)] }
}
/** @param {string} id @param {Say} say */
const openPackage = (id, say) => ({ id: 'package', label: clip(say('title', partsOf(id)), 60), open: { view: 'package', params: { id: id.slice(0, 200) } } })

/** @param {Report} report @param {string} locale @returns {PageBlock[]} */
function reportBlocks(report, locale) {
  const say = words(locale)
  const serious = report.bad.filter((item) => ['malware', 'critical', 'high'].includes(worstOf(item.flaws) ?? '')).length
  const looked = report.total - report.kept.hidden - report.kept.other
  /** @type {PageBlock[]} */
  const blocks = []
  if (report.problem) blocks.push({ type: 'notice', tone: 'warning', ...(report.problem === 'cut' ? { text: say('tooMany', { count: MOST_ADVISORIES * 4 }) } : { title: say('offline'), text: say('offlineText', { reason: clip(report.problem, 200) }) }) })
  blocks.push({
    type: 'stats',
    items: [
      { label: say('packages'), value: report.total, ...(report.direct ? { note: say('asked', { count: report.direct }) } : {}) },
      { label: say('vulnerable'), value: report.bad.length, ...(serious ? { note: say('worst', { count: serious }) } : {}) },
      ...(report.fresh.change === 'none' ? [] : [{ label: say('fresh'), value: report.fresh.items.length + report.fresh.more }]),
    ],
  })
  const { change, items, more } = report.fresh
  if (items.length) {
    const note = [change === 'first' ? say('firstFile') : change === 'large' ? say('large') : say('freshNote'), more ? say('freshMore', { count: more }) : ''].filter(Boolean).join(' ')
    const [shown, rest] = [true, false].map((first) => items.filter((item) => (item.direct !== false || item.secret || risks(item).length > 0) === first).map((item) => freshRow(item, locale)))
    blocks.push({ type: 'list', id: 'fresh', title: say('freshTitle'), rows: shown.length ? shown : rest })
    if (shown.length && rest.length) blocks.push({ type: 'disclosure', id: 'rest', title: say('freshRest'), note: String(rest.length), blocks: [{ type: 'list', id: 'rest-list', rows: rest }] })
    blocks.push({ type: 'text', text: note })
  } else blocks.push({ type: 'text', text: say(change === 'none' ? 'noGit' : change === 'large' ? 'large' : 'same') })
  if (report.bad.length) blocks.push({ type: 'list', id: 'bad', title: say('badTitle'), rows: report.bad.map((item) => badRow(item, locale)) })
  else if (looked && !report.problem) blocks.push({ type: 'notice', tone: 'success', title: say('noBad'), text: say('noBadText', { count: looked }) })
  if (report.asked.length) blocks.push(...newerBlocks(report, locale))
  /** @type {PageBlock[]} */
  const about = [
    {
      type: 'table', id: 'files', columns: [{ key: 'path', label: say('file'), mono: true }, { key: 'eco', label: say('registry') }, { key: 'count', label: say('packages'), format: 'number' }],
      rows: report.files.map((file) => ({ id: file.path.slice(-128), cells: { path: file.path, eco: ECOS[file.eco].label, count: file.failed ? { value: say('unreadable'), tone: /** @type {const} */ ('warning') } : file.count } })),
    },
  ]
  if (report.kept.hidden) about.push({ type: 'text', text: say('hidden', { count: report.kept.hidden }) })
  if (report.kept.other) about.push({ type: 'text', text: say('other', { count: report.kept.other, hosts: plain(report.kept.hosts.join(', ')) }) })
  blocks.push({ type: 'disclosure', id: 'about', title: say('files'), note: String(report.files.length), blocks: about, ...(report.files.some((file) => file.failed) || !looked ? { open: true } : {}) }, { type: 'text', text: say('source') })
  return blocks
}
/** @param {Report} report @param {string} locale @returns {PageBlock[]} */
function newerBlocks(report, locale) {
  const say = words(locale)
  const look = { id: 'newer', label: say('newerLook'), icon: /** @type {const} */ ('search') }
  if (!report.newer) return [{ type: 'buttons', actions: [{ ...look, description: say('newerNote', { count: report.asked.length }) }] }]
  const notes = [report.newer.failed ? say('newerFailed', { count: report.newer.failed }) : '', report.asked.length > MOST_NEWER ? say('newerMost', { count: MOST_NEWER }) : ''].filter(Boolean).join(' ')
  const order = ['patch', 'minor', 'major']
  return [
    {
      type: 'table', id: 'newer', title: say('newer'), empty: { title: say('newest') },
      columns: [{ key: 'name', label: say('name'), sortable: true }, { key: 'used', label: say('used'), mono: true }, { key: 'latest', label: say('latest'), mono: true }, { key: 'step', label: say('step') }, { key: 'at', label: say('out'), format: 'date', sortable: true }],
      rows: report.newer.rows
        .map((row) => ({ ...row, step: compare(partsOf(row.id).version, row.latest) < 0 ? stepOf(partsOf(row.id).version, row.latest) : null }))
        .sort((a, b) => Number(b.deprecated) - Number(a.deprecated) || order.indexOf(b.step ?? '') - order.indexOf(a.step ?? '') || (a.id < b.id ? -1 : 1))
        .map((row) => ({
          id: row.id.slice(0, 128),
          cells: {
            name: { value: partsOf(row.id).name, ...(row.deprecated ? { note: say('deprecated') } : {}) }, used: partsOf(row.id).version, latest: row.latest,
            step: row.step ? { value: say(row.step), tone: row.step === 'major' ? /** @type {const} */ ('warning') : /** @type {const} */ ('neutral') } : '', at: row.at,
          },
          actions: [openPackage(row.id, say)],
        })),
    },
    ...(notes ? [/** @type {PageBlock} */ ({ type: 'text', text: notes })] : []),
  ]
}

/** @param {Place | null} place @param {string} locale @returns {Promise<PageViewData>} */
async function mainPage(place, locale) {
  const say = words(locale)
  if (!place) return { blocks: [{ type: 'empty', icon: 'search', title: say('noPlace'), description: say('noPlaceText') }] }
  const key = keyOf(place)
  let report = (await reports())[key]
  const again = { id: 'again', label: say('again'), icon: /** @type {const} */ ('reload') }
  if (!running.has(key) && !failed.has(key) && !(report && (await current(place, report)))) start(place).catch(() => null)
  // Most projects are done in a moment, and then nothing has to be shown in between.
  const job = running.get(key)
  if (job && !report) await Promise.race([job.promise.catch(() => null), new Promise((done) => setTimeout(done, 1500, null))])
  report = (await reports())[key]
  const busy = running.get(key)
  /** @type {PageBlock[]} */
  const blocks = busy ? [{ type: 'progress', label: say('checking'), since: busy.since }] : []
  const reason = failed.get(key)
  if (reason && !busy) blocks.push({ type: 'notice', tone: 'warning', title: say('cannotRead'), text: clip(reason, 500), actions: [again] })
  if (!report) return { blocks }
  if (!report.files.length) return { blocks: [...blocks, { type: 'empty', icon: 'file', title: say('noLock'), description: say('noLockText'), actions: [again] }] }
  return { blocks: [...blocks, ...reportBlocks(report, locale)], actions: [{ ...again, ...(busy ? { disabled: true } : {}) }] }
}

/** @param {Place | null} place @param {string} id @param {string} locale @returns {Promise<PageViewData>} */
async function packagePage(place, id, locale) {
  const say = words(locale)
  /** @type {Report | undefined} */
  const report = place ? (await reports())[keyOf(place)] : undefined
  const { eco, name, version } = partsOf(id)
  const fresh = report?.fresh.items.find((item) => item.id === id)
  const bad = report?.bad.find((item) => item.id === id)
  if (!report || !ECOS[eco] || (!fresh && !bad && !report.asked.includes(id))) return { blocks: [{ type: 'empty', icon: 'search', title: say('gone') }] }
  const facts = fresh?.secret ? null : await factsOf(eco, name, version).catch(() => null)
  await known.save()
  const flaws = bad?.flaws ?? fresh?.flaws ?? []
  const item = fresh ? { ...fresh, facts, flaws } : { id, direct: bad ? bad.direct : true, via: bad?.via ?? [], from: [], facts, flaws }
  const worst = worstOf(flaws)
  const flags = [...(worst && worst !== 'malware' ? [{ text: say(worst), tone: TONES[worst] }] : []), ...risks(item).filter(({ word }) => word !== 'flaw' && word !== 'flaws').map(({ word, tone }) => ({ text: say(word), tone }))]
  /** @type {PageBlock[]} */
  const blocks = [{ type: 'heading', level: 1, text: titleOf(id), badges: flags.slice(0, 4) }]
  for (const { word, tone } of risks(item)) {
    const text = /** @type {Partial<Record<Word, Word>>} */ ({ malware: 'malwareText', missing: 'missingText', unseen: 'unseenText', young: 'youngText', justOut: 'justOutText', deprecated: 'deprecatedText' })[word]
    if (text) blocks.push({ type: 'notice', tone: tone === 'danger' ? 'danger' : 'warning', text: say(text) })
  }
  if (fresh?.secret) blocks.push({ type: 'notice', tone: 'info', text: say('secretText') })
  /** @type {{ label: string, value: string | number, format?: 'date' }[]} */
  const fields = [{ label: say('registry'), value: ECOS[eco].label }]
  if (item.direct || item.via.length) fields.push({ label: say('brought'), value: item.direct ? say('self') : item.via.join(' › ') })
  if (item.from.length) fields.push({ label: say('replaced'), value: item.from.join(', ') })
  if (facts?.latest) fields.push({ label: say('latest'), value: facts.latest })
  if (facts?.published) fields.push({ label: say('published'), value: facts.published, format: 'date' })
  if (facts?.first) fields.push({ label: say('first'), value: facts.first, format: 'date' })
  if (facts && !facts.missing && !facts.unseen) fields.push({ label: say('licence'), value: facts.licences?.join(', ') || say('noLicence') })
  blocks.push({ type: 'fields', items: fields })
  const links = [facts?.missing || facts?.unseen ? '' : `[${ECOS[eco].label}](${encodeURI(ECOS[eco].page(name, version))})`, facts?.source && /^https:\/\/[\w./~-]+$/.test(facts.source) ? `[${say('sourceCode')}](${facts.source})` : ''].filter(Boolean)
  if (links.length && !fresh?.secret) blocks.push({ type: 'text', text: links.join(' · ') })
  if (flaws.length) {
    blocks.push({ type: 'heading', level: 2, text: say('advisories') })
    for (const flaw of flaws.slice(0, 60)) {
      blocks.push({ type: 'text', text: `**${say(flaw.severity)}** · [${plain(flaw.cve)}](https://osv.dev/vulnerability/${encodeURIComponent(flaw.id)}) · ${flaw.severity === 'malware' ? '' : flaw.fixed ? say('fixedIn', { version: plain(flaw.fixed) }) : say('noFix')}\n\n${plain(flaw.title)}` })
    }
  } else if (!fresh?.secret) blocks.push({ type: 'text', text: say('noneKnown') })
  return { blocks }
}

/** What an agent is asked to do about a report. @param {Report | undefined} report @param {Say} say */
function request(report, say) {
  /** @type {Bad[]} */
  const bad = (report ? report.bad : []).filter((item) => worstOf(item.flaws) !== 'note')
  /** @type {Fresh[]} */
  const risky = (report ? report.fresh.items : []).filter((item) => risks(item).some(({ word }) => word !== 'flaw' && word !== 'flaws'))
  const lines = bad.slice(0, 40).map((item) => {
    const fix = fixAll(item.flaws)
    return `- ${titleOf(item.id)} (${ECOS[partsOf(item.id).eco].label}): ${say(worstOf(item.flaws) ?? 'unknown')}, ${item.flaws.slice(0, 3).map((flaw) => flaw.cve).join(', ')}; ${fix ? say('fixedIn', { version: fix }) : say('noFix')}; ${wayText(item.via, item.direct, say)}`.replace(/; $/, '')
  })
  const others = risky.slice(0, 20).map((item) => `- ${titleOf(item.id)} (${ECOS[partsOf(item.id).eco].label}): ${risks(item).map(({ word, count }) => say(word, { count: count ?? 0 })).join(', ')}`)
  return [lines.length ? `${say('ask')}\n${lines.join('\n')}` : '', others.length ? `${say('askRisk')}\n${others.join('\n')}` : ''].filter(Boolean).join('\n\n')
}

/** @param {Report | undefined} report @param {string} locale @returns {SlotItem | null} */
function itemOf(report, locale) {
  const items = report?.fresh.change === 'changed' || report?.fresh.change === 'large' ? report.fresh.items : []
  if (!report || !items.length) return null
  const say = words(locale)
  const risky = items.filter((item) => risks(item).length)
  const shown = risky.length ? risky : items
  return {
    text: risky.length ? say('statusRisk', { count: risky.length }) : say('status', { count: items.length + report.fresh.more }), icon: risky.length ? 'alert' : 'plus',
    tone: risky.some((item) => risks(item)[0].tone === 'danger') ? 'danger' : risky.length ? 'warning' : 'neutral', detail: clip(say('statusDetail', { names: shown.map((item) => titleOf(item.id)).join(', ') }), 200),
  }
}
let locale = 'en'
/** @param {string} session */
async function showItem(session) {
  await kettu.call('ui.setItem', 'new-packages', itemOf((await reports())[`s:${session}`], locale), { session })
}

// ---- Kettu's side

kettu.on('view.data', ({ view, params, locale: now, context }) => {
  locale = now
  return view === 'package' ? packagePage(placeOf(context), params.id ?? '', now) : mainPage(placeOf(context), now)
})
kettu.on('view.action', async ({ action, context }) => {
  const place = placeOf(context)
  if (!place) return
  if (action === 'again') {
    failed.delete(keyOf(place))
    start(place).catch(() => null)
  }
  if (action === 'newer') await lookNewer(place)
})
kettu.on('action.run', () => ({ open: { view: 'dependencies' } }))
kettu.on('slot.item', async ({ session, locale: now }) => {
  locale = now
  return session ? itemOf((await reports())[`s:${session.id}`], now) : null
})
kettu.on('slot.run', async ({ slot, session, project, locale: now }) => {
  if (slot === 'statusbar.item') return { open: { view: 'dependencies' } }
  const place = session ? { session: session.id } : project ? { project: project.projectKey } : null
  if (!place) return { error: words(now)('noPlace') }
  const kept = (await reports())[keyOf(place)]
  const report = kept && (await current(place, kept)) ? kept : await start(place)
  const text = request(report, words(now))
  return text ? { insert: text } : { notice: report.files.length ? words(now)('noBad') : words(now)('nothing') }
})

/** The lock files of a session after its last turn, to tell when a turn changed them. @type {Map<string, string>} */
const marks = new Map()
kettu.on('session.turnEnded', async ({ session }) => {
  if ((await kettu.call('settings.get', 'watch')) === false) return
  const place = { session: session.id }
  try {
    // Only a turn that touched a lock file is worth a look.
    const { files } = await kettu.call('git.changes', { ...place, limit: 2000 })
    const status = await kettu.call('git.status', place)
    const touched = files.filter((file) => kindOf(file.path)).map((file) => `${file.path} ${file.insertions} ${file.deletions}`)
    const ahead = status?.base?.ahead ?? status?.upstream?.ahead ?? 0
    const mark = `${touched.join()} ${ahead ? status?.commit : ''}`
    if ((!touched.length && !ahead) || marks.get(session.id) === mark) return
    marks.set(session.id, mark)
    const kept = (await reports())[keyOf(place)]
    if (kept && (await current(place, kept))) return
    await start(place)
  } catch {
    // A session without a project, or a project without Git.
  }
})

/** @param {Flaw[]} flaws */
const flawLines = (flaws) => flaws.slice(0, 10).map((flaw) => `  - ${flaw.severity === 'malware' ? 'KNOWN MALWARE' : flaw.severity === 'note' ? 'notice' : `${flaw.severity} vulnerability`} ${flaw.cve}: ${clip(flaw.title, 160)}${flaw.fixed ? ` (fixed in ${flaw.fixed})` : flaw.severity === 'malware' ? '' : ' (no fixed version)'}`)
/** @param {Eco} eco @param {string} name @param {string} version @param {Facts | null} facts @param {Flaw[]} flaws */
function tell(eco, name, version, facts, flaws) {
  const day = (/** @type {number | null | undefined} */ time) => (time ? new Date(time).toISOString().slice(0, 10) : 'unknown')
  if (facts?.unseen) return [`${name} ${version}: this version is not known. It may not exist, or be only just out. The latest known one is ${facts.latest}.`, ...flawLines(flaws)].join('\n')
  if (facts?.missing && !flaws.length) return `${name}: NOT FOUND on ${ECOS[eco].label}. The name may be wrong or made up. Do not install it before the user has confirmed it.`
  const about = facts && !facts.missing ? `published ${day(facts.published)}, package first published ${day(facts.first)}, licence ${facts.licences?.join(', ') || 'not given'}, latest ${facts.latest}` : 'no publishing dates for this registry'
  const flags = risks({ id: '', direct: null, via: [], from: [], facts, flaws: [] }).map(({ word }) => ({ young: 'The package is less than a month old: ask the user before you add it.', justOut: 'This version is less than three days old: an earlier one is safer.', deprecated: 'This version is deprecated: look for what replaces it.' })[/** @type {string} */ (word)]).filter(Boolean)
  return [`${name} ${version}: ${about}`, ...flags.map((flag) => `  - ${flag}`), ...(flaws.length ? flawLines(flaws) : ['  - no known vulnerabilities'])].join('\n')
}

exports.check_packages = async (/** @type {{ registry?: string, packages?: string }} */ args = {}) => {
  const eco = /** @type {Eco} */ (args.registry)
  if (!Object.hasOwn(ECOS, eco ?? '')) throw new Error(`Name one of these registries: ${Object.keys(ECOS).join(', ')}`)
  const asked = String(args.packages ?? '').replace(/\s*==\s*/g, '@').split(/[\s,]+/).filter(Boolean).slice(0, 30)
  if (!asked.length) throw new Error('Name at least one package')
  const closed = await privacy()
  const list = await each(asked, 6, async (text) => {
    const at = text.lastIndexOf('@')
    const given = at > 0 ? text.slice(0, at) : text
    const name = eco === 'pypi' ? pyNeed(given) : eco === 'php' ? given.toLowerCase() : given
    const wanted = at > 0 ? text.slice(at + 1).replace(/^v(?=\d)/, '') : ''
    // A range or a tag such as `latest` names no version, so the latest is what would be installed.
    const version = /^\d[\w.+-]*$/.test(wanted) ? wanted : ''
    if (closed({ name })) return { name, version, facts: null, secret: true }
    const facts = await factsOf(eco, name, version)
    return { name, version: version || facts?.latest || '', facts, secret: false }
  })
  await known.save()
  const { flaws, problem } = await flawsOf([...new Set(list.filter((item) => item.version && !item.secret).map((item) => `${eco}:${item.name}@${item.version}`))])
  const lines = list.map((item) => {
    if (item.secret) return `${item.name}: not looked up, since the user keeps this name private`
    if (!item.version && !item.facts) return `${item.name}: name a version, since the latest is not known for ${ECOS[eco].label}`
    return tell(eco, item.name, item.version, item.facts, flaws.get(`${eco}:${item.name}@${item.version}`) ?? [])
  })
  return [...lines, ...(problem ? [`Not everything could be looked up: ${problem}`] : [])].join('\n')
}

exports.check_dependencies = async (/** @type {{}} */ _args, /** @type {{ session?: string | null }} */ { session } = {}) => {
  if (!session) throw new Error('This works in a session with a project')
  const report = await start({ session })
  if (!report.files.length) return 'This project has no lock file. Install its packages first.'
  const bad = report.bad.slice(0, 60).map((item) => {
    const by = item.direct ? 'asked for by the project' : item.via.length ? `needed by ${item.via.join(' > ')}` : 'indirect'
    const fix = fixAll(item.flaws)
    return [`${titleOf(item.id)} (${ECOS[partsOf(item.id).eco].label}, ${by})${fix ? `: ${fix} fixes all` : ''}`, ...flawLines(item.flaws)].join('\n')
  })
  const fresh = report.fresh.items.map((item) => {
    const flags = risks(item).map(({ word, count }) => words('en')(word, { count: count ?? 0 })).join(', ')
    return `- ${titleOf(item.id)}${item.from.length ? ` instead of ${item.from.join(', ')}` : ''}${item.direct ? '' : ' (indirect)'}${flags ? `: ${flags}` : ''}`
  })
  const kept = report.kept.hidden + report.kept.other
  return [
    `${report.total} packages in ${report.files.map((file) => file.path).join(', ')}.`,
    bad.length ? `Known vulnerabilities in ${report.bad.length} of them:\n${bad.join('\n')}` : 'No known vulnerabilities.',
    report.fresh.change === 'none' ? '' : fresh.length ? `New in this change (${fresh.length + report.fresh.more}):\n${fresh.join('\n')}` : 'No package was added or changed in this branch.',
    kept ? `${kept} packages were not looked up, since their names may be private.` : '',
    report.problem ? `Not everything could be looked up: ${report.problem}` : '',
  ].filter(Boolean).join('\n\n')
}
