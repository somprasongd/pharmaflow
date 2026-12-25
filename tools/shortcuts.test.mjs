// Tests of what keeps an AI from going around make merge. See test/scenarios/merge.md.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { root } from './run.mjs'
import { shortcut } from './shortcuts.mjs'

test('merge/S9 shortcuts around make merge are stopped', () => {
  for (const command of [
    'gh pr merge 12 --merge', '"/c/Program Files/GitHub CLI/gh" pr merge 12', "& 'C:\\Program Files\\GitHub CLI\\gh.exe' pr merge 12", 'gh -R o/r pr merge 1', 'cd x && gh pr merge 1', 'timeout 60 gh pr merge 1',
    'gh api -X PUT repos/o/r/pulls/1/merge', 'gh api repos/o/r/merges -f base=main', 'gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=1', "gh api graphql -f query='mutation { mergePullRequest(input: {}) { x } }'",
    'git push origin main', 'git push origin HEAD:main', 'git push origin x:refs/heads/main', 'git -c http.sslVerify=true push origin main', 'git -C ../a push -u origin main', 'GIT_X=1 git push origin main',
    'git push --force', 'git push -f origin work', 'git push -uf origin work', 'git push --force-with-lease origin work', 'git push origin +work', 'git push origin --delete work', 'git push origin :work', 'git push --mirror',
    'bash -c "git push origin main"', 'echo a; git push origin main', 'git status\ngit push origin main', 'X=$(git push origin main)', 'git push origin \\\n  main',
    'if make verify; then gh pr merge 1 --merge; fi', 'for i in 1 2; do git push origin main; done', '! gh pr merge 1', 'until gh pr merge 1; do sleep 1; done', 'echo 12 | xargs gh pr merge', 'cmd /c git push origin main', 'x="$(git push origin main)"',
    "# don't wait for CI\ngit push origin main\necho 'done'", "echo it's\ngit push origin main", 'git push origin work:heads/main', 'git push origin main>log.txt', 'git push origin main 2>&1', "git push origin 'refs/heads/*'", 'git fetch & git push origin main', 'gh pr -R o/r merge 1',
    'git switch main && git merge work && git push', 'git checkout main; git push origin HEAD', 'cd /main && git push', 'git -C /main push', 'git -C /main push origin 2>&1', 'cd /unknown && git push', 'Set-Location /main; git push', 'git push -o x origin HEAD:main',
    "bash <<'E'\ngit push origin main\nE", 'cat <<E | sh\ngh pr merge 1\nE', 'git push origin main&', 'git fetch &git push origin main', 'echo ${#a}; git push origin main', "echo it\\'s; git push origin main; echo it\\'s", "Start-Process git -ArgumentList 'push','origin','main'", 'Start-Process gh "pr merge 1"',
    'gh api -X PUT repos/o/r/contents/a.md -f branch=main', 'gh api --method=PUT repos/o/r/contents/a.md -f message=x', "gh api -X POST graphql -f query='mutation { mergePullRequest(input: {}) { x } }'", 'gh repo sync o/r --force',
  ]) assert.ok(shortcut(command, 'work'), command)
  assert.ok(shortcut('git push', 'main'))
  assert.ok(shortcut('git push origin HEAD', 'main'))
  assert.ok(shortcut('git push origin 2>&1', 'main'))
  // Which branch a line ends up on is not guessed: it has to name the branch.
  for (const command of [
    'git push origin "$(git branch --show-current)"', 'git push -u origin "$BRANCH"', 'git push origin ${B}', 'git push origin $(echo main)', 'git push origin `echo main`', 'git push origin %B%', 'echo main | xargs git push origin',
    'git checkout . && git push', 'cd ../m && cd web && git push', 'cd ../m && git -C web push', 'for d in ../m; do cd $d; git push; done', 'if cd ../m; then git push; fi', 'git --git-dir=/main/.git push', 'GIT_DIR=/main/.git git push', 'git switch -t origin/main; git push', 'git branch -M main && git push',
    'chdir ../m; git push', 'sl ../m; git push', 'pushd ../m && git push', 'env -C ../m git push', 'gh pr checkout 1 && git push', 'cd ../m; bash -c "git push"', 'git push origin HEAD --quiet; cd x; git push origin @',
  ]) assert.match(shortcut(command, 'work') ?? '', /ระบุชื่อ/, command)
  assert.match(shortcut('git push', undefined), /ระบุชื่อ/)
  for (const command of [
    'make merge', 'git push', 'git push -u origin work', 'git push origin HEAD', 'git push --follow-tags origin work', 'git push origin main-menu', 'git fetch origin main', 'git merge origin/main', 'git stash push main', 'git log main', 'gh pr view 1 --json mergeable', 'gh pr list', 'gh api repos/o/r/pulls/1/merge', 'gh pr create --title "gh pr merge"',
    'git commit -m "do not gh pr merge; git push origin main"', "cat > a.md <<'E'\ngit push origin main\nE\necho done", "$x = @'\ngit push origin main\n'@", 'grep -rn "git push origin main" docs', 'echo "a" 2>&1 | tail -1', '',
    'gh pr merge --help', 'git push --dry-run origin main', 'cd ../m && git push -u origin work', 'git -C ../m push origin HEAD:work', 'git push origin work 2>&1 | tail -3', 'git push -u origin work >log.txt', 'git checkout main -- a.txt && git push', 'gh api --method GET repos/o/r/pulls/1/merge', 'gh api -X GET repos/o/r/git/refs/heads/main', 'gh api -X PUT repos/o/r/contents/a.md -f branch=work', "gh pr create --body \"don't merge\"", 'echo done # git push origin main', "git commit -m \"$(cat <<'E'\ngit push origin main\nE\n)\"",
  ]) assert.equal(shortcut(command, 'work'), undefined, command)
})

test('chores/S17 the command for make trial is looked into', () => {
  for (const command of [
    'make trial CMD="gh pr merge 1 --merge"', "make -C ../m trial TREE=x CMD='git push origin main'", 'CMD="git push origin main" make trial', 'CMD="x && gh pr merge 1" node tools/trial.mjs', 'export CMD="gh pr merge 1"; make trial', '$env:CMD="git push origin main"; make trial', "make trial CMD='bash -c \"gh pr merge 1\"'", 'make trial "CMD=git push origin main"',
    ...[':=', '::=', ':::=', '?=', '+=', '!=', ' = ', ' := '].map((is) => `make trial "CMD${is}git push origin main"`), "make trial CMD:='gh pr merge 1'",
  ]) assert.ok(shortcut(command, 'work'), command)
  for (const command of ['make trial CMD="go test ./..."', 'make trial CMD="grep -rn \'gh pr merge\' docs"', 'echo make trial CMD="gh pr merge 1"', 'make trial CMD="git push origin work"', 'CMD= make trial', "make trial CMD:='go test ./...'"]) assert.equal(shortcut(command, 'work'), undefined, command)
})

// Milliseconds that this thread has worked. Other programs do not count.
const worked = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000 }

// How long f takes. Again and again until the clock has moved far, because on Windows it moves 15.6 ms at a time.
function took(f, clock = worked) {
  f() // this one also compiles
  const start = clock()
  let times = 0
  do { f(); times++ } while (clock() - start < 50)
  return (clock() - start) / times
}

test('merge/S9 a clock that moves in big steps measures the same', () => {
  const coarse = () => Math.floor(worked() / 15.625) * 15.625
  for (const n of [1e4, 1e6]) {
    const work = () => { let x = 0; for (let i = 0; i < n; i++) x += Math.sqrt(i); return x }
    const [fine, rough] = [took(work), took(work, coarse)]
    assert.ok(rough > fine / 3 && rough < fine * 3, `${rough} ms, and ${fine} ms`)
  }
})

// Against as much text in commands of the usual length, on the same machine right now. Usual is 0 to 12 times.
test('merge/S9 a long command does not take long', () => {
  const usual = 'cd ../m && git commit -m "Add a price" && git push origin work 2>&1 | tail -3'
  for (const command of [`echo ${'1'.repeat(60000)}`, `cat <<E\n${'\n'.repeat(20000)}`, `echo "${'a '.repeat(60000)}`, `${'echo a <<E\n'.repeat(2000)}`, `git commit -m '${"\\\\".repeat(30000)}'`]) {
    const short = took(() => { for (let n = 0; n < command.length; n += usual.length) shortcut(usual, 'work') })
    const long = took(() => shortcut(command, 'work'))
    assert.ok(long < 50 * short, `${command.slice(0, 20)}: ${long} ms, and ${short} ms in short commands`)
  }
})

test('merge/S9 Claude Code runs the stop before both shells', () => {
  const [{ matcher, hooks: [hook] }] = JSON.parse(readFileSync(join(root, '.claude/settings.json'), 'utf8')).hooks.PreToolUse
  assert.deepEqual(['Bash', 'PowerShell'].filter((tool) => new RegExp(`^(${matcher})$`).test(tool)), ['Bash', 'PowerShell'])
  const args = hook.args.map((a) => a.replace('${CLAUDE_PROJECT_DIR}', root))
  assert.ok(existsSync(args[0]))
  const run = (input) => spawnSync(hook.command, args, { input, encoding: 'utf8' })
  const call = (command) => run(JSON.stringify({ tool_name: 'Bash', cwd: root, tool_input: { command } }))
  assert.equal(call('git status').status, 0)
  assert.equal(call('git push origin main').status, 2)
  assert.match(call('gh pr merge 1').stderr, /make merge/)
  assert.equal(run('not json').status, 2)
  assert.equal(call('git -C /nowhere push').status, 2)
  // Without this Claude Code goes on when the stop itself cannot run.
  assert.equal(hook.onFailure, 'block')
})
