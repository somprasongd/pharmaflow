// Keeps an AI from going around make merge by habit (docs/design/11-ai-sdlc.md section 4). Claude Code
// runs this before every shell command, see .claude/settings.json. It stops slips, not a determined
// author: a script can still call git. What must hold is in test/scenarios/merge.md.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const name = (word) => word?.split(/[\\/]/).at(-1).replace(/\.exe$/i, '').toLowerCase()
const shells = ['bash', 'sh', 'pwsh', 'powershell', 'cmd', 'eval', 'iex', 'invoke-expression']
const speakers = ['echo', 'printf', 'grep', 'rg', 'write-output', 'write-host', 'select-string']
// The words after these are not commands.
const readers = [...speakers, 'ls', 'cat', 'mkdir', 'rm', 'cp', 'mv', 'touch']
const wrappers = /^(if|then|else|elif|do|while|until|time|timeout|sudo|doas|env|command|builtin|exec|nohup|nice|winpty|xargs|!)$/
const movers = /^(cd|chdir|sl|pushd|popd|set-location|push-location|pop-location)$/i
// With these Git works on another repository or with other settings.
const elsewhere = /^(\$env:)?GIT_(DIR|WORK_TREE|COMMON_DIR|NAMESPACE|CONFIG\w*)\b/i
const setting = /^(push|remote|branch|url|alias|include\w*)\S*\./i

// The words up to the first command that only reads them: sudo grep git.
function active(words) {
  const at = words.findIndex((w) => readers.includes(name(w)))
  return at < 0 ? words : words.slice(0, at)
}

// Whether what is piped into this command is run. A shell with a script or a command only hands it on.
function runsInput(words) {
  const lead = active(words)
  const at = lead.findIndex((w) => shells.includes(name(w)))
  if (at < 0 || (at > 0 && !wrappers.test(name(words[0])) && !/=/.test(words[0]))) return false
  const args = words.slice(at + 1)
  if (lead.slice(0, at).some((w) => name(w) === 'xargs') || args.includes('-')) return true
  if (!/^(ba)?sh$/.test(name(words[at]))) return !args.some((w) => /\.(ps1|bat|cmd)$|^[-/](c|command|f|file)$/i.test(w))
  const script = args.find((w, i) => !/^[-+]/.test(w) && !/^([-+][a-z]*[oO]|--rcfile|--init-file)$/.test(args[i - 1]))
  return !script || script === '/dev/stdin' || args.some((w) => /^-[a-z]*s/.test(w))
}

// A line that goes on, a comment, where output goes, what ends a command, or a word. The shells differ in what takes the
// meaning of a character away: a backslash, or in PowerShell a backtick.
const grammar = (escape, other) => ({
  token: new RegExp(`${escape}\\r?\\n|${escape === '`' ? '<#[^]*?#>|' : ''}(?<=^|[\\s;|&()])#[^\\n]*|(&?[<>]+(?:&[\\d-]*)?)|(&&|\\|\\||\\|&|[;&|\\n(){}${other}]|\\$\\()|((?:"(?:${escape}[^]|[^"${escape}])*"|'[^']*'|${escape}[^\\r\\n]|\\{\\}|[^\\s;|\\n(){}"'&<>${escape}${other}])+)`, 'g'),
  part: new RegExp(`"((?:${escape}[^]|[^"${escape}])*)"|'([^']*)'|${escape}([^\\n])`, 'g'),
  // In double quotes a backslash only counts before these.
  inQuotes: new RegExp(escape === '`' ? '`([^])' : '\\\\(["$`\\\\])', 'g'),
})
const bash = grammar('\\\\', '`')
const powershell = grammar('`', '')

// The simple commands in a line, each as its words, and the texts in it that are commands themselves. The
// text of a heredoc is a command only for a shell.
function commands(text, inPowerShell) {
  const { token, part, inQuotes } = inPowerShell ? powershell : bash
  const given = []
  const code = inPowerShell
    // What is in a here-string is one word, and in a list each is one.
    ? text.replace(/@(['"])\r?\n([\s\S]*?)\r?\n\1@/g, (_, q, body) => `'${body.replaceAll("'", '')}'`).replace(/@\(([^()]*)\)/g, (_, items) => items.replace(/\s*\n\s*/g, ' '))
    : text.replace(/^([^\n]*?)(?<!<)<<-?[ \t]*(?!<)(['"]?)(\w+)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3(?=\n|\)|$)/gm, (_, before, q, word, after, body) => {
      if (`${before} ${after}`.split(/[\s|;&()]+/).some((w) => shells.includes(name(w)))) given.push(body)
      return `${before}${after}`
    })
  const found = [[]]
  // For a command that reads a pipe, the first command that writes to it, and for one with <<< its text.
  const pipes = new Map()
  const texts = new Map()
  const open = []
  let group
  let target = false
  let last
  for (const { 1: redirect, 2: end, 3: word, index } of code.matchAll(token)) {
    const words = found.at(-1)
    if (redirect) {
      // The 2 of 2>&1 is not a word of the command, and neither is the file.
      if (last?.end === index && /^\d+$/.test(last.word)) words.pop()
      target = /&[\d-]+$/.test(redirect) ? false : redirect
    } else if (end) {
      // What a command or variable in the middle gives is not known here.
      if (/^(\$\(|[`({])$/.test(end) && words.length) words.push('$')
      if (words.length) {
        group = found.length - 1
        found.push([])
      }
      if (/^\|&?$/.test(end) && group !== undefined) pipes.set(found.length - 1, group)
      if (/[({]$/.test(end)) open.push(found.length - 1)
      // All commands in (…) and {…} write to what follows.
      if (/^[)}]$/.test(end)) group = open.pop()
      else group = undefined
      target = false
    } else if (word) {
      const plain = (inPowerShell ? word : word.replace(/\$(?=["'])/g, '')).replace(part, (_, a, b, c) => (a ?? b ?? c).replace(a === undefined ? /(?!)/ : inQuotes, '$1'))
      // A character that lost its meaning does not start a command.
      const live = word.replace(inPowerShell ? /`[^]/g : /\\[^]/g, '')
      if (!word.startsWith("'")) for (const [, a, b] of live.matchAll(inPowerShell ? /\$\(([^)]*)\)/g : /\$\(([^)]*)\)|`([^`]*)`/g)) given.push(a ?? b)
      if (target === '<<<') texts.set(found.length - 1, plain)
      if (!target) words.push(plain)
      target = false
    }
    last = word && { word, end: index + word.length }
  }
  // echo "…" | bash
  for (const [i, words] of found.entries()) {
    if (!(pipes.has(i) || texts.has(i)) || !runsInput(words)) continue
    if (texts.has(i)) given.push(texts.get(i))
    for (let from = i, to; (to = from) !== undefined && pipes.has(to) && (to === i || !runsInput(found[to]));) {
      from = pipes.get(to)
      for (let n = from; n < to; n++) given.push([...(speakers.includes(name(found[n][0])) ? found[n].slice(1) : found[n]), texts.get(n) ?? ''].join(' ').replace(/\\n/g, '\n'))
    }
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

// The command of Git in these words, with the options before it and the words after it.
function gitIn(words, start = words.findIndex((w) => name(w) === 'git')) {
  if (start < 0) return undefined
  let at = start + 1
  while (words[at]?.startsWith('-')) at += /^(-c|-C|--git-dir|--work-tree|--namespace)$/.test(words[at]) ? 2 : 1
  return { before: words.slice(0, start), options: words.slice(start + 1, at), command: words[at], args: words.slice(at + 1) }
}

// The texts in a command that a shell or Git runs, each with whether PowerShell reads it and whether it
// runs in a shell of its own.
function inside(words, inPowerShell) {
  const git = gitIn(words)
  const shell = (git?.before ?? words).map(name).find((w) => shells.includes(w))
  if (speakers.includes(name(words[0])) || (!shell && !/^(submodule|rebase|bisect)$/.test(git?.command))) return []
  const other = /^(pwsh|powershell|cmd|iex|invoke-expression)$/.test(shell) || (shell === 'eval' && inPowerShell)
  return words.filter((w) => /\s/.test(w)).map((w) => [w.replace(/^(--?[\w-]+=|-x)/, ''), other, !/^(eval|iex|invoke-expression)$/.test(shell)])
}

// After these a push without a name goes to another place. Which one is not worked out: the push has to name it.
function changesBranch(words) {
  const lead = active(words)
  const at = lead.findIndex((w) => /^(git|gh)$/.test(name(w)))
  if (at < 0) return false
  if (name(words[at]) === 'gh') return words.includes('checkout')
  const { command, args } = gitIn(words, at)
  const plain = args.filter((a, i) => !a.startsWith('-') && !/^(--onto|-x|--exec|-s|--strategy|-X|--strategy-option|-f|--file|--type|--default|--comment|--value)$/.test(args[i - 1]))
  if (command === 'checkout') return !args.includes('--') || !args[args.indexOf('--') + 1]
  if (command === 'branch') return args.some((a) => /^(-[a-z]*[mMcCfu]|--(move|copy|force|set-upstream-to|unset-upstream)\b)/.test(a))
  if (command === 'stash') return plain[0] === 'branch'
  if (command === 'rebase') return plain.length > 1
  if (command === 'remote') return /^(add|rename|rm|remove|set-)/.test(plain[0])
  // A name alone only shows the setting.
  if (command === 'config') return args.some((a) => setting.test(a)) && plain[0] !== 'get' && !args.some((a) => /^(--get\S*|--list|-l)$/.test(a)) && (plain.length > 1 || args.some((a) => /^--(unset|add|replace|remove|rename)/.test(a)))
  return /^(switch|symbolic-ref)$/.test(command)
}

function changesFolder(words) {
  const lead = active(words)
  const git = lead.findIndex((w) => /^(git|gh)$/.test(name(w)))
  const before = git < 0 ? lead : lead.slice(0, git)
  // GIT_DIR=… before a program is only for that program.
  return before.some((w, i) => movers.test(w) || /^(cd|chdir)(\.\.|[\\/])/i.test(w) || (elsewhere.test(w) && (words[i + 1] === '=' || words.slice(i + 1).every((x) => /=|^-/.test(x)))))
}

// What bash -c does to the branch stays, and what it does to its folder does not.
function moves(text, inPowerShell, within = false) {
  const { found, given } = commands(text, inPowerShell)
  return found.some((words) => changesBranch(words) || (!within && changesFolder(words)) || inside(words, inPowerShell).some(([t, other, own]) => moves(t, other, own)))
    || given.some((t) => moves(t, inPowerShell, true))
}

// The same for the options of this one push, or of what runs it.
const isElsewhere = ({ before, options }) => before.some((w) => elsewhere.test(w) || /^(xargs|-C|--chdir\b.*)$/.test(w)) || options.some((o) => /^(-C$|--(git-dir|work-tree|namespace)\b)/.test(o) || setting.test(o))

/** Why this command may not run, or undefined. branch: what is checked out where it starts, if known. */
export function shortcut(text, branch, inPowerShell = false) {
  const { found, given, unclear, code } = commands(text, inPowerShell)
  const here = branch && !moves(text, inPowerShell) ? branch : undefined
  for (const inner of given) {
    const why = shortcut(inner, here, inPowerShell)
    if (why) return why
  }
  for (const line of found) {
    const first = name(line[0])
    if (speakers.includes(first)) continue
    // PowerShell takes the words of another command as a list.
    const words = first === 'start-process' ? line.flatMap((w) => w.split(/[,\s]+/)) : line
    const git = gitIn(words)
    const shell = words.findIndex((w) => shells.includes(name(w)))
    const there = isElsewhere({ before: words.slice(0, Math.max(shell, 0)), options: git?.options ?? [] }) ? undefined : here
    for (const [inner, other] of inside(words, inPowerShell)) {
      const why = shortcut(inner, there, other)
      if (why) return why
    }
    for (const [i, word] of words.entries()) {
      if (name(word) === 'gh') {
        const why = github(words.slice(i + 1))
        if (why) return why
      }
      if (name(word) !== 'git' || !words.includes('push')) continue
      const it = gitIn(words, i)
      const why = it.command === 'push' && push(it.args, isElsewhere(it) ? undefined : here)
      if (why) return why
    }
  }
  if (unclear && /\bpr\s+merge\b|\bpush\b.*\bmain\b/.test(code)) return 'ใช้คำสั่งที่เครื่องหมายคำพูดไม่ครบคู่กับการ merge หรือ push เข้า main'
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { tool_name: tool, tool_input: { command = '' }, cwd } = JSON.parse(readFileSync(0, 'utf8'))
    let branch
    try { branch = execFileSync('git', ['branch', '--show-current'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { /* not a repository */ }
    const why = shortcut(command, branch, tool === 'PowerShell')
    if (why) {
      console.error(`ห้าม${why} · การส่งงานเข้า main ใช้ make merge ซึ่งตรวจใบผ่าน ผลรีวิว และคำอนุญาตของเจ้าของก่อน (docs/design/11-ai-sdlc.md ข้อ 4)`)
      process.exitCode = 2
    }
  } catch (e) {
    console.error(`ตัวกั้นทางลัดตรวจคำสั่งนี้ไม่ได้: ${e.message}`)
    process.exitCode = 2
  }
}
