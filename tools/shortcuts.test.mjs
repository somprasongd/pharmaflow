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
    'echo "git push origin main" | bash', 'printf "git push origin main\\n" | bash', 'echo "git push origin main" |& bash', 'echo "git push origin main" | tee a | bash', 'echo "git push origin main" | env A=1 sh -e',
    'git rebase --exec="git push origin main" x', "bash -c $'git push origin main'", 'echo git push origin main | sudo sh', 'bash <<< "git push origin main"', 'bash -c "git push origin \\"main\\""', 'git submodule foreach "git push origin main"', 'git push origin m\\ain', 'echo "`git push origin main`"',
    "bash <<'E'\ngit push origin main\nE", 'cat <<E | sh\ngh pr merge 1\nE', 'git push origin main&', 'git fetch &git push origin main', 'echo ${#a}; git push origin main', "echo it\\'s; git push origin main; echo it\\'s", "Start-Process git -ArgumentList 'push','origin','main'", 'Start-Process gh "pr merge 1"',
    'echo a | bash; echo "git push origin main" | bash', '(echo "git push origin main") | bash', '{ echo a; echo "git push origin main"; } | sh', 'echo "git push origin main" | bash -s', 'echo "git push origin main" | sudo -u me bash', 'cat <<< "git push origin main" | bash', 'echo "git push origin main" | xargs -I{} bash -c "{}"',
    '# in D:\\work\\\ngit push origin main', 'git rebase -x"git push origin main" x',
    'gh api -X PUT repos/o/r/contents/a.md -f branch=main', 'gh api --method=PUT repos/o/r/contents/a.md -f message=x', "gh api -X POST graphql -f query='mutation { mergePullRequest(input: {}) { x } }'", 'gh repo sync o/r --force',
  ]) assert.ok(shortcut(command, 'work'), command)
  assert.ok(shortcut('git push', 'main'))
  assert.ok(shortcut('git push origin HEAD', 'main'))
  assert.ok(shortcut('git push origin 2>&1', 'main'))
  // Which branch a line ends up on is not guessed: it has to name the branch.
  for (const command of [
    'git push origin "$(git branch --show-current)"', 'git push -u origin "$BRANCH"', 'git push origin ${B}', 'git push origin $(echo main)', 'git push origin `echo main`', 'git push origin %B%', 'echo main | xargs git push origin',
    'git checkout . && git push', 'cd ../m && cd web && git push', 'cd ../m && git -C web push', 'for d in ../m; do cd $d; git push; done', 'if cd ../m; then git push; fi', 'git --git-dir=/main/.git push', 'GIT_DIR=/main/.git git push', 'git switch -t origin/main; git push', 'git branch -M main && git push',
    'git -c push.default=upstream push', 'git config push.default upstream && git push', 'git rebase origin/main main && git push', 'git stash branch main && git push', 'git checkout main -- && git push', 'git worktree add ../x && git -C ../x push', 'time cd ../m && git push',
    'export GIT_DIR=/main/.git; git push', 'GIT_CONFIG_COUNT=1 git push', 'git config set push.default upstream; git push', 'git remote set-url origin x && git push', 'git symbolic-ref HEAD refs/heads/main; git push', 'sudo env cd ../m; git push',
    'sudo -u me git switch main; git push', 'env -u X git checkout main && git push', 'nice git checkout main; git push', 'winpty git checkout main; git push', 'timeout -s KILL 5 git checkout main && git push', 'sudo -u me gh pr checkout 1; git push', 'declare -x GIT_DIR=/main/.git; git push', 'GIT_DIR=/main/.git; git push', 'cmd /c git switch main; git push',
    'eval "cd ../m"; git push', 'GIT_DIR=/main/.git bash -c "git push"', 'env -C ../m bash -c "git push"', 'git -C ../m rebase x --exec "git push"', 'git -C ../m submodule foreach "git push"', 'bash -c "git checkout main"; git push', 'echo "git checkout main" | bash; git push', 'X="$(git checkout main)"; git push',
    'git config --unset branch.work.merge; git push', 'git config --add push.default upstream; git push', 'git config --file .git/config push.default upstream; git push',
    'chdir ../m; git push', 'sl ../m; git push', 'pushd ../m && git push', 'env -C ../m git push', 'gh pr checkout 1 && git push', 'cd ../m; bash -c "git push"', 'git push origin HEAD --quiet; cd x; git push origin @',
  ]) assert.match(shortcut(command, 'work') ?? '', /ระบุชื่อ/, command)
  assert.match(shortcut('git push', undefined), /ระบุชื่อ/)
  assert.match(shortcut('git push origin ($b)', 'work', true), /ระบุชื่อ/)
  for (const command of ['$out = git checkout main 2>&1; git merge -q work; git push', '$r = gh pr checkout 1; git push', '$null = Set-Location ..\\m; git push', '$null = cd ../m; git push', 'cmd /c "git switch main"; git push', 'cd..; git push', 'cd\\; git push', '$env:GIT_DIR="x"; git push']) assert.match(shortcut(command, 'work', true) ?? '', /ระบุชื่อ/, command)
  for (const command of ["Start-Process git -ArgumentList @('push','origin','main')", "Start-Process git -ArgumentList @(\n  'push',\n  'origin', 'main'\n)", "('git push origin main') | iex", '"git push origin main" | iex', "@'\ngit push origin main\n'@ | iex", 'echo "<#"; git push origin main; echo "#>"', '<# x #> git push origin main', 'echo "D:\\m\\"; git push origin main; echo "D:\\m\\"', 'Write-Output D:\\work\\; git push origin main', 'git push origin `\n  main', 'bash -c "git push origin main"', "Start-Process git -ArgumentList 'push','origin','main'"]) assert.ok(shortcut(command, 'work', true), command)
  for (const command of [
    'make merge', 'git push', 'git push -u origin work', 'git push origin HEAD', 'git push --follow-tags origin work', 'git push origin main-menu', 'git fetch origin main', 'git merge origin/main', 'git stash push main', 'git log main', 'gh pr view 1 --json mergeable', 'gh pr list', 'gh api repos/o/r/pulls/1/merge', 'gh pr create --title "gh pr merge"',
    'git commit -m "do not gh pr merge; git push origin main"', "cat > a.md <<'E'\ngit push origin main\nE\necho done", 'grep -rn "git push origin main" docs', 'echo "a" 2>&1 | tail -1', '',
    'git commit -m "Explain \\`git push origin main\\` rule"', 'gh pr create --body "not \\`gh pr merge\\`, nor \\$(gh pr merge)"',
    'git stash pop && git push', 'git reset --soft HEAD~1 && git commit -m x && git push', 'git cherry-pick a && git push', 'git revert a; git push', 'git worktree list && git push', 'git ls-remote; git push', 'git config --get push.default; git push', 'git remote show origin && git push', 'git remote get-url origin && git push', 'grep -rn git docs && git push', 'git rebase origin/main && git push', 'git rebase --onto a b && git push',
    'GIT_TERMINAL_PROMPT=0 git push', 'GIT_PAGER=cat git log -1 && git push', 'GIT_EDITOR=true git commit --amend; git push', 'git -C ../m status && git push', 'echo cd && git push', 'ls checkout cd && git push',
    'echo "git push origin main" | grep bash', 'grep -n "git push origin main" tools | grep sh', 'git log | grep "git push origin main" > bash',
    'git config remote.origin.url && git push', 'git config push.default; git push', 'git config get push.default; git push', 'git config --file .git/config push.default; git push', 'git config user.name x && git push',
    'echo "never git push origin main" | bash scripts/notify.sh', 'echo "git push origin main" | bash -c "cat"', 'bash scripts/n.sh <<< "git push origin main"', 'echo "git push origin main" | sudo grep bash', 'bash -c "cd web && npm test" && git push', 'GIT_CONFIG_NOSYSTEM=1 git fetch && git push', 'mkdir cd; git push', 'node scripts/cd.mjs && git push',
    'git add web/src/features/checkout && git push', 'git add switch cd && git commit -m "switch" && git push', 'git fetch && git merge origin/main && git push', 'git restore a.txt; git push', 'git -c http.sslVerify=true push', 'echo "git push origin main" | grep push',
    'gh pr merge --help', 'git push --dry-run origin main', 'cd ../m && git push -u origin work', 'git -C ../m push origin HEAD:work', 'git push origin work 2>&1 | tail -3', 'git push -u origin work >log.txt', 'git checkout main -- a.txt && git push', 'gh api --method GET repos/o/r/pulls/1/merge', 'gh api -X GET repos/o/r/git/refs/heads/main', 'gh api -X PUT repos/o/r/contents/a.md -f branch=work', "gh pr create --body \"don't merge\"", 'echo done # git push origin main', "git commit -m \"$(cat <<'E'\ngit push origin main\nE\n)\"",
  ]) assert.equal(shortcut(command, 'work'), undefined, command)
})

test('merge/S9 PowerShell', () => {
  for (const command of ["$x = @'\ngit push origin main\n'@", 'git -C D:\\a\\ status; git push origin work', 'if ($a) { git push }', 'git commit -m "a `"b`" git push origin main"']) assert.equal(shortcut(command, 'work', true), undefined, command)
})

test('merge/S9 a long command does not take long', () => {
  for (const command of [`echo ${'a '.repeat(5000)} | bash ${'bash '.repeat(3000)}`, `echo ${'a '.repeat(60000)}`, `${'echo a | bash '.repeat(3000)}`, `git add ${'git '.repeat(5000)}`, `echo ${'1'.repeat(60000)}`, `cat <<E\n${'\n'.repeat(20000)}`, `echo "${'a '.repeat(60000)}`, `${'echo a <<E\n'.repeat(2000)}`, `git commit -m '${"\\\\".repeat(30000)}'`]) {
    const start = Date.now()
    shortcut(command, 'work')
    assert.ok(Date.now() - start < 1000, command.slice(0, 20))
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
  // The two shells do not read a backslash the same way.
  assert.equal(call('echo D:\\work\\; git push origin main').status, 0)
  assert.equal(run(JSON.stringify({ tool_name: 'PowerShell', cwd: root, tool_input: { command: 'echo D:\\work\\; git push origin main' } })).status, 2)
  assert.equal(call('git push origin main').status, 2)
  assert.match(call('gh pr merge 1').stderr, /make merge/)
  assert.equal(run('not json').status, 2)
  assert.equal(call('git -C /nowhere push').status, 2)
  // Without this Claude Code goes on when the stop itself cannot run.
  assert.equal(hook.onFailure, 'block')
})
