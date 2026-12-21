import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The app is local-only: once installed, the clinic's browsers must not fetch
// anything from the internet (CLAUDE.md, "Non-negotiable constraints"). A
// remote font, script, image or analytics URL would tell a third party the
// clinic's address on every page view — and the API's Content-Security-Policy
// would block it anyway, so it would also be broken. These checks fail the
// test run if one comes back. Fonts are self-hosted in `src/assets/fonts/`.

const srcDir = fileURLToPath(new URL('.', import.meta.url))
const distClientDir = fileURLToPath(new URL('../dist/client/', import.meta.url))

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
}

type Hit = { file: string; line: number; text: string }

function findLines(files: string[], root: string, pattern: RegExp, skipLine?: RegExp): Hit[] {
  return files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .map((text, index) => ({ file: relative(root, file), line: index + 1, text: text.trim() }))
      .filter(({ text }) => pattern.test(text) && !(skipLine?.test(text) ?? false))
      .map((hit) => ({ ...hit, text: hit.text.slice(0, 160) })),
  )
}

const ABSOLUTE_URL = /https?:\/\//i
// A CSS resource that leaves the site: `url(https://…)`, `url(//host/…)`, or
// an `@import` of either.
const REMOTE_CSS_RESOURCE = /(?:url\(\s*|@import\s+)['"]?(?:https?:)?\/\//i

describe('no remote URL in the frontend source', () => {
  const sourceFiles = walk(srcDir)

  it('finds the stylesheets it is meant to check (guards this test itself)', () => {
    const css = sourceFiles.filter((file) => extname(file) === '.css')
    expect(css.map((file) => relative(srcDir, file))).toContain('styles.css')
  })

  it('has no http(s):// URL in any src/**/*.css, comments included', () => {
    const css = sourceFiles.filter((file) => extname(file) === '.css')
    expect(findLines(css, srcDir, ABSOLUTE_URL)).toEqual([])
    expect(findLines(css, srcDir, REMOTE_CSS_RESOURCE)).toEqual([])
  })

  it('has no http(s):// string literal in application code', () => {
    const code = sourceFiles.filter(
      (file) => /\.(ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file),
    )
    // A quote followed by a scheme is a URL the code would use; prose in a
    // comment line is not. XML namespaces are identifiers, never fetched.
    const literal = /['"`]https?:\/\/(?!www\.w3\.org\/)/i
    const commentLine = /^(\/\/|\/\*|\*)/
    expect(findLines(code, srcDir, literal, commentLine)).toEqual([])
  })

  it('ships every font file its @font-face rules point to', () => {
    const css = readFileSync(join(srcDir, 'styles.css'), 'utf8')
    const fontUrls = [...css.matchAll(/url\(\s*['"]?([^'")]+\.woff2)['"]?\s*\)/g)].map(
      (match) => match[1],
    )
    expect(fontUrls.length).toBeGreaterThan(0)
    for (const url of fontUrls) {
      expect(url.startsWith('./'), url).toBe(true)
      expect(existsSync(join(srcDir, url)), url).toBe(true)
    }
  })
})

// Checked only when a build is present (`pnpm build`): the files the API
// actually serves. A stale `dist/` fails here until it is rebuilt.
describe.skipIf(!existsSync(join(distClientDir, '_shell.html')))(
  'no remote URL in the built frontend (dist/client)',
  () => {
    it('has no http(s):// URL in the shell', () => {
      expect(findLines([join(distClientDir, '_shell.html')], distClientDir, ABSOLUTE_URL)).toEqual(
        [],
      )
    })

    it('has no remote resource in the built stylesheets, and serves the fonts itself', () => {
      const built = walk(distClientDir)
      const css = built.filter((file) => extname(file) === '.css')
      expect(css.length).toBeGreaterThan(0)
      // Licence banners (e.g. Tailwind's) carry a URL in a comment; only
      // url()/@import targets are ever fetched.
      expect(findLines(css, distClientDir, REMOTE_CSS_RESOURCE)).toEqual([])
      expect(findLines(css, distClientDir, /fonts\.(googleapis|gstatic)\.com/i)).toEqual([])

      const fontUrls = css.flatMap((file) =>
        [...readFileSync(file, 'utf8').matchAll(/url\(\s*['"]?([^'")]+\.woff2)['"]?\s*\)/g)].map(
          (match) => match[1],
        ),
      )
      expect(fontUrls.length).toBeGreaterThan(0)
      for (const url of fontUrls) {
        expect(url.startsWith('/assets/'), url).toBe(true)
        expect(existsSync(join(distClientDir, url)), url).toBe(true)
      }
    })

    it('mentions no Google font host anywhere in the build', () => {
      const text = walk(distClientDir).filter((file) => /\.(html|css|js|json|txt)$/.test(file))
      expect(findLines(text, distClientDir, /fonts\.(googleapis|gstatic)\.com/i)).toEqual([])
    })
  },
)
