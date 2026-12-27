# PharmaFlow - single entry point for project commands (GNU Make 3.81+)
#
# Rules
#  - Add a target only when it works. Planned targets: docs/design/10-project-structure.md
#  - Keep recipes to plain commands that run in both cmd and sh. Longer logic goes in tools/.
#  - CI calls these same targets.

.DEFAULT_GOAL := help

# Make reads a $ in a value as its own, and could even run a part of it here. The tools get what was typed.
override CMD := $(value CMD)
override TREE := $(value TREE)
override FILE := $(value FILE)
override ISSUE := $(value ISSUE)
override COMMENT := $(value COMMENT)
override DIR := $(value DIR)
override DB := $(value DB)
override WORKERS := $(value WORKERS)
export CMD TREE FILE ISSUE COMMENT DIR DB WORKERS

.PHONY: help setup dev dev-shop gen check test build verify review ask merge trial trial-clean prove ready finish

help:
	$(info make setup   Install dependencies (needs Go and Node.js))
	$(info make dev     Run the database, server and web app at http://127.0.0.1:5173)
	$(info make dev-shop  Make the first shop in the database of make dev. It asks for names and a password)
	$(info make gen     Regenerate code after changing api/, db/migrations/ or queries.sql)
	$(info make check   Check format, types, module boundaries and the design system)
	$(info make test    Run all tests with a real PostgreSQL)
	$(info make build   Build everything into bin/)
	$(info make verify  Run what this change needs before a merge, and write the pass)
	$(info make review  Print what a reviewer needs, after make verify has passed)
	$(info make trial   Run CMD='...' in a copy of this code that is removed after. DB=1 adds a PostgreSQL, TREE=... takes another version)
	$(info make trial-clean  Remove what a killed trial left behind)
	$(info make prove   Break the code as .verify/breaks.json says and show which tests notice. DB=1 for tests with a database)
	$(info make ready   Take in main, run the gate and print what a reviewer needs. ISSUE=... writes the task file)
	$(info make ask     Print what the owner has to allow before make merge. Changes and sends nothing)
	$(info make merge   Merge this branch after the gate, the review and the owner's word)
	$(info make finish  Remove this worktree and its branch after the merge)
	$(info verify, ready, merge and test wait for each other across the worktrees of this machine)
	@exit 0

setup:
	npm ci --no-audit --no-fund
	go mod download

dev:
	node tools/dev.mjs

dev-shop:
	node tools/dev.mjs create-shop

gen:
	node tools/gen.mjs

check:
	node tools/check.mjs

test:
	node tools/turn.mjs tools/test.mjs

build:
	npm run build --workspace design-system
	npm run build --workspace web
	go build -trimpath -o bin/ ./cmd/...

verify:
	node tools/turn.mjs tools/verify.mjs

review:
	@node tools/review.mjs

ask:
	@node tools/ask.mjs

merge:
	@node tools/merge.mjs

trial:
	@node tools/trial.mjs

trial-clean:
	@node tools/trial.mjs clean

prove:
	@node tools/prove.mjs

ready:
	@node tools/ready.mjs

finish:
	@node tools/finish.mjs
