import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The session guard lives on the pathless `_app` layout (routes/_app.tsx).
// A route file created outside it would be reachable without signing in —
// the API would still refuse its data, but the screen would render.
describe('route tree', () => {
  const source = readFileSync(new URL('../routeTree.gen.ts', import.meta.url), 'utf8')
  const block = /export interface FileRoutesById \{([\s\S]*?)\n\}/.exec(source)
  const ids = [...(block?.[1] ?? '').matchAll(/^\s*'?([^':\s]+)'?:/gm)].map((match) => match[1])

  it('is read correctly (guards this test itself)', () => {
    expect(ids).toContain('__root__')
    expect(ids).toContain('/_app/patients/$patientId')
    expect(ids.length).toBeGreaterThanOrEqual(11)
  })

  it('has every screen under the guarded layout, except the sign-in screen', () => {
    const unguarded = ids.filter((id) => id !== '__root__' && !id.startsWith('/_app'))
    expect(unguarded).toEqual(['/login'])
  })

  it('puts the guard on that layout', () => {
    const layout = readFileSync(new URL('./_app.tsx', import.meta.url), 'utf8')
    expect(layout).toMatch(/beforeLoad:[\s\S]*AuthHelper\.requireSession/)
  })
})
