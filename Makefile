# PharmaFlow - single entry point for project commands (GNU Make 3.81+)
#
# Rules
#  - Add a target only when it works. Planned targets: docs/design/10-project-structure.md
#  - Keep recipes to plain commands that run in both cmd and sh. Longer logic goes in tools/.
#  - CI calls these same targets.

.DEFAULT_GOAL := help
.PHONY: help setup build check

help:
	$(info make setup   Install dependencies (needs Node.js))
	$(info make build   Build the design system page and check colour contrast)
	$(info make check   Check DESIGN.md against tokens.css)
	@exit 0

setup:
	npm --prefix design-system ci

build:
	npm --prefix design-system run build

check:
	npm --prefix design-system run lint
