# PharmaFlow - single entry point for project commands (GNU Make 3.81+)
#
# Rules
#  - Add a target only when it works. Planned targets: docs/design/10-project-structure.md
#  - Keep recipes to plain commands that run in both cmd and sh. Longer logic goes in tools/.
#  - CI calls these same targets.

.DEFAULT_GOAL := help
.PHONY: help setup dev gen check test build verify review merge

help:
	$(info make setup   Install dependencies (needs Go and Node.js))
	$(info make dev     Run the database, server and web app at http://127.0.0.1:5173)
	$(info make gen     Regenerate code after changing api/, db/migrations/ or queries.sql)
	$(info make check   Check format, types, module boundaries and the design system)
	$(info make test    Run all tests with a real PostgreSQL)
	$(info make build   Build everything into bin/)
	$(info make verify  Run what this change needs before a merge, and write the pass)
	$(info make review  Print what a reviewer needs, after make verify has passed)
	$(info make merge   Merge this branch after the gate, the review and the owner's word)
	@exit 0

setup:
	npm ci --no-audit --no-fund
	go mod download

dev:
	node tools/dev.mjs

gen:
	node tools/gen.mjs

check:
	node tools/check.mjs

test:
	node tools/test.mjs

build:
	npm run build --workspace design-system
	npm run build --workspace web
	go build -trimpath -o bin/ ./cmd/...

verify:
	node tools/verify.mjs

review:
	@node tools/review.mjs

merge:
	@node tools/merge.mjs
