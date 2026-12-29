/**
 * Server-side highlighters for the homepage's code and terminal panels.
 *
 * The homepage animates its panels with CSS alone: every line is fully
 * rendered on the first frame and revealed with `clip-path` plus `steps()`.
 * That only works if the colouring happens here, on the server, because
 * slicing an HTML string in the browser while it types would split tags.
 *
 * These are lexers for display, one line at a time, not parsers. What they
 * must never do is mangle input, so each one escapes first and then wraps
 * tokens in `<span class="tok-*">`, which `config/css.ts` colours from the
 * `--stx-syntax-*` variables the rest of the app's code samples use.
 */

/** Escape only what can open a tag or an entity. Quotes stay literal so strings still match. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The binaries a homepage command can start with. */
const BINARIES = ['curl', 'buddy', 'bun', 'bunx', 'npm']

const CLI_TOKEN = new RegExp([
  '(#[^\\n]*$)', // trailing shell comment
  '(\'(?:[^\'\\\\]|\\\\.)*\'|"(?:[^"\\\\]|\\\\.)*")', // quoted string
  '(https?:\\/\\/[^\\s]+)', // url
  '(\\$[A-Z_][A-Z0-9_]*)', // environment variable
  '((?<![\\w-])--?[a-zA-Z][a-zA-Z0-9-]*(?:=[^\\s]+)?)', // flags
  `\\b(${BINARIES.join('|')})\\b`,
  '\\b([a-z]+:[a-z0-9:-]+)\\b', // namespaced subcommands (hq:connect)
].join('|'), 'gm')

/**
 * Shell and buddy commands. A quoted string or a URL wins over anything
 * inside it, so a flag-looking word in a header value is not coloured.
 */
export function highlightCli(command: string): string {
  return escapeHtml(command).replace(
    CLI_TOKEN,
    (match, comment, string, url, env, flag, bin, subcmd) => {
      if (comment)
        return `<span class="tok-com">${comment}</span>`
      if (string || url)
        return `<span class="tok-str">${match}</span>`
      if (env)
        return `<span class="tok-num">${env}</span>`
      if (flag)
        return `<span class="tok-flag">${flag}</span>`
      if (bin)
        return `<span class="tok-cmd">${bin}</span>`
      if (subcmd)
        return `<span class="tok-fn">${subcmd}</span>`
      return match
    },
  )
}

const HTML_TOKEN = /(&lt;!--.*?--&gt;)|(&lt;\/?)([a-zA-Z][\w-]*)|([a-zA-Z][\w:-]*)(=)("[^"]*"|'[^']*')|(\/?&gt;)/g

/**
 * One line of HTML: comments, tag names, attribute names and values. Runs on
 * the escaped text, so `&lt;` is what opens a tag here.
 */
export function highlightHtml(line: string): string {
  return escapeHtml(line).replace(
    HTML_TOKEN,
    (match, comment, open, tag, attr, eq, value, close) => {
      if (comment)
        return `<span class="tok-com">${comment}</span>`
      if (open)
        return `<span class="tok-op">${open}</span><span class="tok-tag">${tag}</span>`
      if (attr)
        return `<span class="tok-prop">${attr}</span><span class="tok-op">${eq}</span><span class="tok-str">${value}</span>`
      if (close)
        return `<span class="tok-op">${close}</span>`
      return match
    },
  )
}

const TS_KEYWORDS = ['import', 'from', 'export', 'default', 'const', 'await', 'async', 'return', 'new']

const TS_TOKEN = new RegExp([
  '(\\/\\/.*$)', // line comment
  '(\'(?:[^\'\\\\]|\\\\.)*\'|"(?:[^"\\\\]|\\\\.)*"|`(?:[^`\\\\]|\\\\.)*`)', // string
  `\\b(${TS_KEYWORDS.join('|')})\\b`,
  '\\b(true|false|null|undefined)\\b',
  '\\b(\\d+(?:\\.\\d+)?)\\b',
  '([A-Za-z_$][\\w$]*)(?=\\s*\\??\\.?\\()', // a call
  '([A-Za-z_$][\\w$]*)(?=\\s*:)', // an object key
].join('|'), 'gm')

/** One line of TypeScript or JavaScript. */
export function highlightTs(line: string): string {
  return escapeHtml(line).replace(
    TS_TOKEN,
    (match, comment, string, keyword, constant, num, call, key) => {
      if (comment)
        return `<span class="tok-com">${comment}</span>`
      if (string)
        return `<span class="tok-str">${string}</span>`
      if (keyword)
        return `<span class="tok-cmd">${keyword}</span>`
      if (constant)
        return `<span class="tok-bool">${constant}</span>`
      if (num)
        return `<span class="tok-num">${num}</span>`
      if (call)
        return `<span class="tok-fn">${call}</span>`
      if (key)
        return `<span class="tok-prop">${key}</span>`
      return match
    },
  )
}

/** The tone an event row carries, which picks its badge colour. */
export type EventTone = 'ok' | 'info' | 'warn' | 'goal'

export interface EventLine {
  /** `VIEW`, `EVENT`, `GOAL`, `FUNNEL`, `MAIL`, or another short verb. */
  verb: string
  /** The page, the event name, or the message. */
  target: string
  /** A source, a count, or a short verdict. */
  result: string
  /** A time, a country code, or empty. */
  time: string
  tone: EventTone
}

/**
 * One row of the live event stream: verb, target, result badge, and a short
 * tail. Each part is escaped on its own, so a path can carry any character.
 */
export function highlightEvent(line: EventLine): string {
  return `<span class="evt-verb">${escapeHtml(line.verb)}</span>`
    + `<span class="evt-target">${escapeHtml(line.target)}</span>`
    + `<span class="evt-badge evt-badge--${line.tone}">${escapeHtml(line.result)}</span>`
    + `<span class="evt-time">${escapeHtml(line.time)}</span>`
}

/** The visible text of a highlighted line, for character budgets and tests. */
export function visibleText(html: string): string {
  return html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}
