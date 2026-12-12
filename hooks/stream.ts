import { createParser } from './parse'
import type { Parsed } from './parse'

type Reader = { fs: { read(path: string, range: { offset: number; length: number }): Promise<string> } }
type Cursor = {
  path: string; start: number; offset: number; tail: string; content: boolean
  parse: ReturnType<typeof createParser>
}
export type Streams = Map<string, Cursor>

const CHUNK = 1024 * 1024

/** Cursors are session-local. A rotation or a failed read starts a new parser. */
export async function scanLog($: Reader, path: string, size: number, start: number, command?: string,
  hint?: string, streams?: Streams, id = path) {
  let cursor = streams?.get(id)
  if (!cursor || cursor.path !== path || cursor.start !== start || cursor.offset >= size) {
    cursor = { path, start, offset: start, tail: '', content: false, parse: createParser(command, hint) }
  }
  streams?.delete(id)
  let parsed: Parsed | undefined
  while (cursor.offset < size) {
    let length = Math.min(CHUNK, size - cursor.offset)
    const offset = cursor.offset
    let text = await $.fs.read(path, { offset, length })
    // Back off a split UTF-8 codepoint before decoding the next block.
    for (let n = 0; n < 3 && offset + length < size && text.endsWith('�'); n++) {
      text = await $.fs.read(path, { offset, length: --length })
    }
    if (!text) return
    cursor.content ||= !!text.trim()
    cursor.tail = (cursor.tail + text.slice(-64)).slice(-64)
    parsed = cursor.parse(text)
    cursor.offset += length
  }
  streams?.set(id, cursor)
  if (parsed && cursor.content) return { parsed, tail: cursor.tail }
}
