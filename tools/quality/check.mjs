import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve, posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import MarkdownIt from 'markdown-it'
import GithubSlugger from 'github-slugger'
import { parse } from 'yaml'

const parser = new MarkdownIt()

// Use the Git inventory for case-sensitive links even on Windows. Include untracked work.
export function inspect(files, read) {
  const errors = []
  const docs = new Map()
  const refs = []
  let skills = 0
  for (const name of files) {
    if (/\.ya?ml$/i.test(name)) {
      try {
        parse(read(name))
      } catch (error) {
        errors.push(name + ' ' + error.message)
      }
    }
    if (!name.endsWith('.md')) continue
    const body = read(name).replace(/\r\n/g, '\n')
    if (name.endsWith('/SKILL.md')) {
      skills++
      try {
        const header = parse(/^---\n([\s\S]*?)\n---\n/.exec(body)?.[1] ?? '')
        if (header?.name !== posix.basename(posix.dirname(name)) ||
            typeof header.description !== 'string' || !header.description.trim()) {
          errors.push(name + ' invalid skill name or description')
        }
      } catch (error) {
        errors.push(name + ' ' + error.message)
      }
    }
    const ids = new Set()
    const slugger = new GithubSlugger()
    const tokens = parser.parse(body, {})
    docs.set(name, ids)
    for (const [i, block] of tokens.entries()) {
      if (block.type !== 'inline') continue
      if (tokens[i - 1]?.type === 'heading_open') {
        const heading = block.children.filter(t => ['text', 'code_inline'].includes(t.type))
          .map(t => t.content).join('')
        ids.add(slugger.slug(heading))
      }
      for (const t of block.children) {
        const href = t.type === 'image' ? t.attrGet('src') : t.attrGet('href')
        if (href === null || /^(?:https?:|mailto:)/i.test(href)) continue
        refs.push({ name, line: (block.map?.[0] ?? 0) + 1, href })
      }
    }
  }
  for (const { name, line, href } of refs) {
    try {
      const [path, fragment] = href.split(/#(.*)/s)
      const file = decodeURIComponent(path.split('?')[0])
      const target = file ? posix.normalize(posix.join(posix.dirname(name), file)) : name
      if (file.startsWith('/') || !files.has(target)) throw Error('missing file')
      if (fragment && docs.has(target) && !docs.get(target).has(decodeURIComponent(fragment))) {
        throw Error('missing heading')
      }
    } catch (error) {
      errors.push(name + ':' + line + ' ' + href + ' (' + error.message + ')')
    }
  }
  return { markdown: docs.size, links: refs.length, skills, errors }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.chdir(resolve(import.meta.dirname, '../..'))
  const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { encoding: 'utf8' }).split('\0').filter(p => p && existsSync(p))
  const result = inspect(new Set(paths), p => readFileSync(p, 'utf8'))
  console.log(result)
  if (result.errors.length) process.exitCode = 1
}
