// Keeps an AI from going around make merge by habit (docs/design/11-ai-sdlc.md section 4). Claude Code
// runs this before every shell command, see .claude/settings.json. It stops slips, not a determined
// author: a script can still call git. What must hold is in test/scenarios/merge.md.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const name = (word) => word?.split(/[\\/]/).at(-1).replace(/\.exe$/i, '').toLowerCase()
const shells = ['bash', 'sh', 'pwsh', 'powershell', 'cmd', 'eval', 'iex', 'invoke-expression']
const speakers = ['echo', 'printf', 'grep', 'rg', 'write-output', 'write-host', 'select-string']
const movers = ['cd', 'chdir', 'sl', 'pushd', 'popd', 'set-location', 'push-location', 'pop-location', 'switch', 'checkout', 'symbolic-ref', 'xargs']

// A comment, where output goes, what ends a command, or a word.
const token = /(?<=^|[\s;|&()])#[^\n]*|(&?[<>]+(?:&[\d-]*)?)|(&&|\|\||[;&|\n(){}`]|\$\()|((?:"(?:\\.|`.|[^"\\`])*"|'[^']*'|\\[^\n]|[^\s;|\n(){}"'&`<>\\])+)/g
const quoted = /"((?:\\.|`.|[^"\\`])*)"|'([^']*)'/g

// The simple commands in a line, each as its words. The text of a heredoc is a command only for a shell.
function commands(text) {
  const given = []
  const code = text.replace(/^([^\n]*?)<<-?[ \t]*(['"]?)(\w+)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3(?=\n|\)|$)/gm, (_, before, q, word, after, body) => {
    if (`${before} ${after}`.split(/[\s|;&()]+/).some((w) => shells.includes(name(w)))) given.push(body)
    return `${before}${after}`
  }).replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "''").replace(/[\\`]\r?\n/g, ' ')
  const found = [[]]
  let target = false
  let last
  for (const { 1: redirect, 2: end, 3: word, index } of code.matchAll(token)) {
    const words = found.at(-1)
    if (redirect) {
      // The 2 of 2>&1 is not a word of the command, and neither is the file.
      if (last?.end === index && /^\d+$/.test(last.word)) words.pop()
      target = !/&[\d-]+$/.test(redirect)
    } else if (end) {
      // What a command or variable in the middle gives is not known here.
      if (/^(\$\(|`|\{)$/.test(end) && words.length) words.push('$')
      if (words.length) found.push([])
      target = false
    } else if (word) {
      if (!word.startsWith("'")) for (const [, inner] of word.matchAll(/\$\(([^)]*)\)/g)) given.push(inner)
      if (!target) words.push(word.replace(quoted, (_, a, b) => a ?? b))
      target = false
    }
    last = word && { word, end: index + word.length }
  }
  return { found, given, unclear: /['"]/.test(code.replace(token, '')), code }
}

function github(words) {
  const at = words.findIndex((w) => /^(pr|api|repo)$/.test(w))
  const rest = words.slice(at + 1)
  const plain = rest.filter((w, i) => !w.startsWith('-') && !/^(-R|--repo)$/.test(rest[i - 1]))
  if (words[at] === 'pr' && plain[0] === 'merge' && !rest.includes('--help')) return 'merge PR เอง'
  if (words[at] === 'repo' && plain[0] === 'sync' && plain.length > 1) return 'เขียนทับ branch บน GitHub'
  if (words[at] !== 'api') return undefined
  if (rest.includes('graphql')) return rest.some((w) => /mergePullRequest|mergeBranch|updateRefs?\b|createCommitOnBranch|enablePullRequestAutoMerge/.test(w)) ? 'merge หรือย้าย branch ผ่าน API' : undefined
  const method = rest.map((w, i) => /^(?:-X|--method)(?:=?(.+))?$/.exec(w)?.slice(1).concat(rest[i + 1]).find(Boolean)).find(Boolean)
  const writes = method ? !/^(GET|HEAD)$/i.test(method) : rest.some((w) => /^(-[fF]|--field|--raw-field|--input)/.test(w))
  const toBranch = rest.some((w) => /^branch=(?!main$)/.test(w))
  if (writes && rest.some((w) => /\/(merge|merges)$|\/git\/refs?\b/.test(w) || (/\/contents\//.test(w) && !toBranch))) return 'merge หรือย้าย branch ผ่าน API'
}

function push(args, branch) {
  if (args.includes('--dry-run')) return undefined
  if (args.some((a) => /^(--force|--mirror|--all|--branches|--delete|--prune)|^-[a-z]*[fd]|^\+|^:/.test(a))) return 'เขียนทับหรือลบของบน GitHub'
  const plain = args.filter((a, i) => !a.startsWith('-') && !/^(-o|--push-option|--repo|--exec|--receive-pack)$/.test(args[i - 1]))
  const to = (plain.length > 1 ? plain.slice(1) : ['HEAD', ...plain.filter((p) => p.includes('$'))]).map((r) => r.split(':').at(-1).replace(/^(refs\/)?heads\//, '')).map((r) => (/^(HEAD|@)$/.test(r) ? branch : r))
  if (to.some((r) => r === 'main' || r?.includes('*'))) return 'push เข้า main'
  if (to.some((r) => !r || /[$%]/.test(r))) return 'push โดยไม่รู้ว่าจะไปที่ branch ใด ให้ระบุชื่อ เช่น git push origin <branch>'
}

const isGit = (words) => words.some((w) => name(w) === 'git')
// After these the branch is another one. Which one is not worked out: the push has to name it.
const moves = (words) => (words.some((w) => movers.includes(name(w))) && !(words.includes('checkout') && words.includes('--')))
  || words.some((w) => /^(GIT_(DIR|WORK_TREE)=|--(git-dir|work-tree|chdir)\b)/.test(w))
  || (words.includes('-C') && (isGit(words) || name(words[0]) === 'env'))
  || (isGit(words) && words.includes('branch') && words.some((w) => /^(-[a-z]*[mMcCf]|--(move|copy|force))$/.test(w)))

/** Why this command may not run, or undefined. branch: what is checked out where it starts, if known. */
export function shortcut(text, branch) {
  const { found, given, unclear, code } = commands(text)
  const here = found.some(moves) ? undefined : branch
  for (const inner of given) {
    const why = shortcut(inner, here)
    if (why) return why
  }
  for (const line of found) {
    const first = name(line[0])
    if (speakers.includes(first)) continue
    // PowerShell takes the words of another command as a list.
    const words = first === 'start-process' ? line.flatMap((w) => w.split(/[,\s]+/).map((x) => x.replace(/^['"]|['"]$/g, ''))) : line
    if (words.some((w) => shells.includes(name(w)))) {
      const inner = words.filter((w) => /\s/.test(w)).map((w) => shortcut(w, here)).find(Boolean)
      if (inner) return inner
    }
    for (const [i, word] of words.entries()) {
      const rest = words.slice(i + 1)
      // What make trial runs in its copy.
      const inTrial = /^(?:\$env:)?CMD\s*(?::{1,3}|[?+!])?=(.*)$/is.exec(word)
      const why = inTrial && shortcut(inTrial[1], here)
      if (why) return why
      if (name(word) === 'gh') {
        const why = github(rest)
        if (why) return why
      }
      if (name(word) !== 'git') continue
      let at = 0
      while (rest[at]?.startsWith('-')) at += /^(-c|-C|--git-dir|--work-tree|--namespace)$/.test(rest[at]) ? 2 : 1
      if (rest[at] === 'push') {
        const why = push(rest.slice(at + 1), here)
        if (why) return why
      }
    }
  }
  if (unclear && /\bpr\s+merge\b|\bpush\b.*\bmain\b/.test(code)) return 'ใช้คำสั่งที่เครื่องหมายคำพูดไม่ครบคู่กับการ merge หรือ push เข้า main'
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { tool_input: { command = '' }, cwd } = JSON.parse(readFileSync(0, 'utf8'))
    let branch
    try { branch = execFileSync('git', ['branch', '--show-current'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { /* not a repository */ }
    const why = shortcut(command, branch)
    if (why) {
      console.error(`ห้าม${why} · การส่งงานเข้า main ใช้ make merge ซึ่งตรวจใบผ่าน ผลรีวิว และคำอนุญาตของเจ้าของก่อน (docs/design/11-ai-sdlc.md ข้อ 4)`)
      process.exitCode = 2
    }
  } catch (e) {
    console.error(`ตัวกั้นทางลัดตรวจคำสั่งนี้ไม่ได้: ${e.message}`)
    process.exitCode = 2
  }
}
