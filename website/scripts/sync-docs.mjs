// Copies the repository's Markdown documentation into website/.generated/docs so the site
// renders the same files GitHub shows. docs/*.md, CONTRIBUTING.md and SECURITY.md stay the
// single source of truth; this script only renames them to lowercase page slugs and rewrites
// links: links between synced pages stay relative, links to any other repository file become
// GitHub URLs. `--watch` re-syncs on change for `npm start`.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, watch } from 'node:fs';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const website = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(website, '..');
const out = join(website, '.generated', 'docs');
const github = 'https://github.com/Buco7854/cswatch';

/** Repository-relative POSIX path of each synced page -> generated file name. */
function pages() {
  const map = new Map();
  for (const name of readdirSync(join(root, 'docs')).sort()) {
    if (name.endsWith('.md')) map.set(`docs/${name}`, name.toLowerCase());
  }
  map.set('CONTRIBUTING.md', 'contributing.md');
  map.set('SECURITY.md', 'security.md');
  return map;
}

const toPosix = (path) => path.split(sep).join('/');

function rewriteTarget(target, source, map) {
  if (/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(target)) return target;
  const hash = target.indexOf('#');
  const path = hash < 0 ? target : target.slice(0, hash);
  const anchor = hash < 0 ? '' : target.slice(hash);
  const resolved = posix.normalize(posix.join(posix.dirname(source), decodeURI(path)));
  if (resolved.startsWith('..'))
    throw new Error(`${source}: link leaves the repository: ${target}`);
  const page = map.get(resolved);
  if (page) return page + anchor;
  // Images beside the docs are copied with them.
  if (resolved.startsWith('docs/images/')) return resolved.slice('docs/'.length);
  const absolute = join(root, resolved);
  if (!existsSync(absolute)) throw new Error(`${source}: link to a missing file: ${target}`);
  const kind = statSync(absolute).isDirectory() ? 'tree' : 'blob';
  return `${github}/${kind}/main/${encodeURI(resolved)}${anchor}`;
}

function rewrite(markdown, source, map) {
  const lines = markdown.split('\n');
  let fence = null;
  const result = [];
  for (const line of lines) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence[0]) && marker[1].length >= fence.length) fence = null;
      result.push(line);
      continue;
    }
    if (fence) {
      result.push(line);
      continue;
    }
    result.push(
      line
        // Inline links and images: [text](target "title")
        .replace(
          /(\]\()(<[^>]+>|[^)\s]+)((?:\s+"[^"]*")?\))/g,
          (_, open, target, close) => open + rewriteTarget(target, source, map) + close,
        )
        // Reference definitions: [label]: target
        .replace(
          /^(\s{0,3}\[[^\]]+\]:\s+)(\S+)/,
          (_, open, target) => open + rewriteTarget(target, source, map),
        ),
    );
  }
  return result.join('\n');
}

/** The site shows its own table of contents, so a list made only of in-page links goes. */
function dropInPageContents(markdown) {
  return markdown.replace(/\n(?:- \[[^\]]+\]\(#[^)]+\)\n)+/, '\n');
}

export function sync() {
  const map = pages();
  mkdirSync(out, { recursive: true });
  // Files are replaced in place and stale ones removed, so a running dev server never
  // sees the folder empty.
  const expected = new Set(['images']);
  for (const [source, name] of map) {
    const text = readFileSync(join(root, source), 'utf8');
    const body = rewrite(dropInPageContents(text), source, map);
    const front = `---\ncustom_edit_url: ${github}/edit/main/${source}\n---\n\n`;
    const file = join(out, name);
    const content = front + body;
    if (!existsSync(file) || readFileSync(file, 'utf8') !== content) writeFileSync(file, content);
    expected.add(name);
  }
  for (const name of readdirSync(out))
    if (!expected.has(name)) rmSync(join(out, name), { recursive: true, force: true });
  const images = join(root, 'docs', 'images');
  rmSync(join(out, 'images'), { recursive: true, force: true });
  if (existsSync(images)) cpSync(images, join(out, 'images'), { recursive: true });
  return map.size;
}

const count = sync();
console.log(`Synced ${count} pages into ${toPosix(relative(root, out))}`);

if (process.argv.includes('--watch')) {
  let timer;
  const again = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        sync();
      } catch (error) {
        console.error(error.message);
      }
    }, 100);
  };
  watch(join(root, 'docs'), { recursive: true }, again);
  for (const file of ['CONTRIBUTING.md', 'SECURITY.md']) watch(join(root, file), again);
  console.log('Watching docs/ for changes');
}
