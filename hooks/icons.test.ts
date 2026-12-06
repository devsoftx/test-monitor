import { expect, test } from 'claude-code/testing'

import { languageBadge, statusIcon } from './icons'
import type { IconKind } from './icons'

const KINDS: IconKind[] = ['passed', 'failed', 'errored', 'skipped', 'running', 'interrupted', 'quiet', 'files']

test('every status icon is one whole SVG of the asked size', async () => {
  for (const kind of KINDS) {
    const svg = statusIcon(kind, 14)
    expect({ kind, isWhole: svg.startsWith('<svg ') && svg.endsWith('</svg>') && svg.includes('width="14"') }).toEqual({
      kind,
      isWhole: true,
    })
  }
})

test('a count of zero is drawn grey', async () => {
  expect(statusIcon('failed', 16, true)).toContain('#8b949e')
  expect(statusIcon('failed', 16, true)).not.toContain('#e5534b')
})

test("a language's badge carries its letters; an unknown one a flask; a UI runner a browser mark", async () => {
  expect(languageBadge('pytest', 'Python')).toContain('>Py</text>')
  expect(languageBadge('cargo', 'Rust')).toContain('>Rs</text>')
  expect(languageBadge('generic', '')).not.toContain('<text')
  expect(languageBadge('playwright', 'JavaScript')).toContain('stroke="#24292f"')
  expect(languageBadge('jest', 'JavaScript')).not.toContain('stroke="#24292f"')
})
