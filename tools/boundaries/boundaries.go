// Package boundaries checks the rules in docs/design/10-project-structure.md that the Go
// compiler cannot: who may call whom, and who may touch which table.
//
// A table belongs to the module in the name of the migration that creates it:
// 00012_stock_add_backorder.sql belongs to stock.
package boundaries

import (
	"fmt"
	"io/fs"
	"path"
	"regexp"
	"slices"
	"strings"
)

const repo = "github.com/somprasongd/pharmaflow/"

// Modules lists, in order, every module and the modules it may call.
type Modules struct {
	names []string
	calls map[string][]string
}

func ParseModules(text string) (Modules, []string) {
	m := Modules{calls: map[string][]string{}}
	var problems []string
	for line := range strings.Lines(text) {
		line, _, _ = strings.Cut(line, "#")
		name, calls, ok := strings.Cut(strings.TrimSpace(line), ":")
		if !ok {
			continue
		}
		for _, c := range strings.Fields(calls) {
			if !slices.Contains(m.names, c) {
				problems = append(problems, fmt.Sprintf("modules.txt: %s may only call modules above it, not %s", name, c))
			}
		}
		m.names = append(m.names, name)
		m.calls[name] = strings.Fields(calls)
	}
	return m, problems
}

// CheckImports takes "package import import ..." lines, as go list prints them.
func CheckImports(m Modules, packages []string) (problems []string) {
	add := func(format string, a ...any) { problems = append(problems, fmt.Sprintf(format, a...)) }
	for _, line := range packages {
		f := strings.Fields(line)
		if len(f) == 0 {
			continue
		}
		from := strings.TrimPrefix(f[0], repo)
		me, inModule := moduleOf(from)
		if inModule && !slices.Contains(m.names, me) {
			add("%s: add module %s to tools/boundaries/modules.txt", from, me)
		}
		for _, i := range f[1:] {
			to, ours := strings.CutPrefix(i, repo)
			if !ours {
				continue
			}
			other, toModule := moduleOf(to)
			switch {
			case strings.HasPrefix(from, "internal/platform/") && !strings.HasPrefix(to, "internal/platform/") && to != "db":
				add("%s: platform must not know %s", from, to)
			case inModule && toModule && other != me && !slices.Contains(m.calls[me], other):
				add("%s: %s must not call %s", from, me, other)
			case inModule && !toModule && !strings.HasPrefix(to, "internal/platform/"):
				add("%s: a module may only use platform and other modules, not %s", from, to)
			}
		}
	}
	return problems
}

// CheckSeen takes the same lines for ./... and refuses imports of our own code that is not among
// them: testdata, folders that start with _ or . and what go.mod ignores. Lint never reads those.
func CheckSeen(packages []string) (problems []string) {
	seen := map[string]bool{}
	for _, line := range packages {
		name, _, _ := strings.Cut(line, " ")
		seen[strings.TrimSpace(name)] = true
	}
	for _, line := range packages {
		for i, name := range strings.Fields(line) {
			if i > 0 && strings.HasPrefix(name, repo) && !seen[name] {
				problems = append(problems, fmt.Sprintf("%s: no lint or test looks into %s", strings.Fields(line)[0], name))
			}
		}
	}
	return problems
}

func moduleOf(pkg string) (string, bool) {
	rest, ok := strings.CutPrefix(pkg, "internal/modules/")
	name, _, _ := strings.Cut(rest, "/")
	return name, ok
}

var (
	comment   = regexp.MustCompile(`--[^\n]*`)
	created   = regexp.MustCompile(`(?i)\bcreate\s+(?:or\s+replace\s+)?(materialized\s+view|view|table)\s+(?:if\s+not\s+exists\s+)?([\w".]+)`)
	qualified = regexp.MustCompile(`(?i)\b(?:app|drug_ref)\.\w+`)
	writes    = regexp.MustCompile(`(?i)\b(insert\s+into|update|delete\s+from|merge\s+into|truncate)\b`)
	migration = regexp.MustCompile(`^\d{5}_([a-z]+)_\w+\.sql$`)
)

type object struct {
	owner string
	view  bool
}

// CheckSQL reads db/migrations for the owner of every table and view, then checks that each
// module's queries.sql stays with its own. (A table without its schema never gets here:
// sqlc does not find it.) The report module reads every view and writes nothing.
func CheckSQL(m Modules, root fs.FS) (problems []string) {
	add := func(format string, a ...any) { problems = append(problems, fmt.Sprintf(format, a...)) }
	objects := map[string]object{}
	files, _ := fs.Glob(root, "db/migrations/*.sql")
	for _, file := range files {
		name := migration.FindStringSubmatch(path.Base(file))
		if name == nil || (name[1] != "platform" && !slices.Contains(m.names, name[1])) {
			add("%s: name it 00000_<module>_<change>.sql", file)
			continue
		}
		for _, c := range created.FindAllStringSubmatch(read(root, file), -1) {
			if !qualified.MatchString(c[2]) {
				add("%s: write the schema of %s (app or drug_ref)", file, c[2])
				continue
			}
			key := strings.ToLower(c[2])
			if _, exists := objects[key]; !exists {
				objects[key] = object{name[1], !strings.EqualFold(c[1], "table")}
			}
		}
	}
	files, _ = fs.Glob(root, "internal/modules/*/internal/*db/queries.sql")
	for _, file := range files {
		me, _ := moduleOf(file)
		sql := read(root, file)
		for _, t := range qualified.FindAllString(sql, -1) {
			o, known := objects[strings.ToLower(t)]
			switch {
			case !known:
				add("%s: no migration creates %s", file, t)
			case me == "report" && !o.view:
				add("%s: report reads views only, not table %s", file, t)
			case me != "report" && o.owner != me:
				add("%s: %s belongs to %s, call that module instead", file, t, o.owner)
			}
		}
		if me == "report" && writes.MatchString(sql) {
			add("%s: report must not write", file)
		}
	}
	return problems
}

func read(root fs.FS, file string) string {
	b, err := fs.ReadFile(root, file)
	if err != nil {
		panic(err) // the name came from this same file system
	}
	return comment.ReplaceAllString(string(b), "")
}
