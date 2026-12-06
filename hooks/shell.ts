/** The top-level shell words, redirects, and operators used by the monitor. */
export type Segment = {
  text: string
  words: string[]
  redirects: { op: string; target: string }[]
  separator: string
}

const REDIRECTION = /^(?:\d+|&)?(?:<<<|<<-?|<>|>>|[<>][&|]?)/
const SEPARATOR = /^(?:&&|\|\||\|&|[&|;\n])/

// Quotes and expansions can nest. Advance past them without interpreting them
// or exposing any of their operators to the surrounding command.
function protectedEnd(text: string, at: number, end: string, shell = false): number {
  for (let i = at; i < text.length; i++) {
    const ch = text[i]
    if (ch === end) return i + 1
    if (end === "'") continue
    if (ch === '\\') i++
    else if (text.startsWith('$(', i)) i = protectedEnd(text, i + 2, ')', true) - 1
    else if (text.startsWith('${', i)) i = protectedEnd(text, i + 2, '}', true) - 1
    else if (ch === '`' || (shell && (ch === '"' || ch === "'"))) i = protectedEnd(text, i + 1, ch, ch === '`') - 1
    else if (shell && ch === '(') i = protectedEnd(text, i + 1, ')', true) - 1
  }
  return text.length
}

function wordEnd(text: string, at: number): number {
  let i = at
  while (i < text.length) {
    const ch = text[i]
    if (!ch || /[\s&|;<>]/.test(ch)) break
    if (ch === '\\') i = Math.min(i + 2, text.length)
    else if (text.startsWith('$(', i)) i = protectedEnd(text, i + 2, ')', true)
    else if (text.startsWith('${', i)) i = protectedEnd(text, i + 2, '}', true)
    else if (ch === '"' || ch === "'" || ch === '`') i = protectedEnd(text, i + 1, ch, ch === '`')
    else i++
  }
  return i
}

export function splitShell(text: string): Segment[] {
  const segments: Segment[] = []
  let start = 0
  let words: string[] = []
  let redirects: Segment['redirects'] = []
  let redirect: string | undefined
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\' && text[i + 1] === '\n') { i += 2; continue }
    if (ch !== '\n' && ch && /\s/.test(ch)) { i++; continue }
    if (ch === '#') {
      const end = text.indexOf('\n', i)
      i = end < 0 ? text.length : end
      continue
    }
    const op = REDIRECTION.exec(text.slice(i))?.[0]
    if (op) { redirect = op; i += op.length; continue }
    const separator = SEPARATOR.exec(text.slice(i))?.[0]
    if (separator) {
      if (words.length || redirects.length) segments.push({ text: text.slice(start, i).trim(), words, redirects, separator })
      start = i += separator.length
      words = []
      redirects = []
      redirect = undefined
      continue
    }
    const end = wordEnd(text, i)
    const word = text.slice(i, end)
    if (redirect) {
      redirects.push({ op: redirect, target: word })
      redirect = undefined
    } else words.push(word)
    i = end
  }
  if (words.length || redirects.length) segments.push({ text: text.slice(start).trim(), words, redirects, separator: '' })
  return segments
}

/** Decode literal quoting and escapes without running shell expansions. */
export function shellWord(raw: string): string {
  return decodeWord(raw) ?? ''
}

/** Expand only bare or braced names with known values. Never evaluate a shell expression. */
export function expandShellWord(raw: string, variables: ReadonlyMap<string, string>, assignment = false): string | undefined {
  return decodeWord(raw, variables, assignment)
}

function decodeWord(raw: string, variables?: ReadonlyMap<string, string>, assignment = false): string | undefined {
  let quote = ''
  let value = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === quote) quote = ''
    else if (!quote && (ch === "'" || ch === '"')) quote = ch
    else if (ch === '\\' && quote !== "'" && (!quote || /[$`"\\\n]/.test(raw[i + 1] ?? ''))) {
      const next = raw[++i]
      if (next !== '\n') value += next ?? ''
    } else if (variables && ch === '$' && quote !== "'") {
      const match = /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/.exec(raw.slice(i))
      const replacement = match && variables.get(match[1] ?? match[2] ?? '')
      if (!match || replacement == null || (!quote && !assignment && /[\s*?\[\]]/.test(replacement))) return undefined
      value += replacement
      i += match[0].length - 1
    } else {
      if (variables && !quote && !assignment && /[*?\[\]]/.test(ch ?? '')) return undefined
      value += ch
    }
  }
  if (variables && (quote || /[$`]/.test(value))) return undefined
  return value
}
