// Package boundaries checks the rules in docs/design/10-project-structure.md that the Go
// compiler cannot: who may call whom, and who may touch which table.
//
// A table belongs to the module with the name of its schema: stock.lot belongs to stock.
// 00012_stock_add_backorder.sql may change only what belongs to stock.
package boundaries

import (
	"fmt"
	"io/fs"
	"path"
	"regexp"
	"slices"
	"strconv"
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

// CheckShipped takes every package that is in the program of a shop, and refuses the one with the made-up data of tests.
func CheckShipped(packages []string) (problems []string) {
	if slices.Contains(packages, repo+"internal/platform/db/dbtest") {
		problems = append(problems, "gate/S50 cmd: the program of a shop must not have internal/platform/db/dbtest, which is for tests and make dev")
	}
	return problems
}

func moduleOf(pkg string) (string, bool) {
	rest, ok := strings.CutPrefix(pkg, "internal/modules/")
	name, _, _ := strings.Cut(rest, "/")
	return name, ok
}

var migration = regexp.MustCompile(`^\d{5}_([a-z]+)_\w+\.sql$`)

// CheckSQL checks that the SQL of each module stays in the schema with the module's name. In
// queries.sql a module reads and writes only its own. In db/migrations it may also refer to
// another module's table with a foreign key, and call the functions of org and platform that
// row security needs. The report module reads every view and writes nothing.
//
// It does not know which names are aliases, so an alias may not be a module's name. It finds
// mistakes, not every way to hide a name: SQL that is put together while it runs, such as
// format('delete from %I.lot', x), is for the reviewer.
func CheckSQL(m Modules, root fs.FS) (problems []string) {
	add := func(format string, a ...any) { problems = append(problems, fmt.Sprintf(format, a...)) }
	db := database{owners: []string{"platform"}, tables: map[string]string{}, functions: map[string]bool{}}
	for _, name := range m.names {
		if name != "report" {
			db.owners = append(db.owners, name)
		}
	}
	const notYours = "%s: %s belongs to %s, call that module instead (if %[3]s is an alias, rename it)"
	hidden := func(file, me string, sql []token) {
		if setsSearchPath(sql) {
			add("%s: search_path may only be set to '' in a function, so that every name shows its owner", file)
		}
		for i, t := range sql {
			if t.kind != word && i > 1 && sql[i-1].is("&") && sql[i-2].is("u") {
				add("%s: write names and strings without U&", file)
			}
			if t.text == "public" && i+1 < len(sql) && sql[i+1].is(".") && me != "platform" {
				add("%s: what is in schema public belongs to nobody", file)
			}
		}
	}

	schemas := map[string]bool{}
	tokens := map[string][]token{}
	migrations, _ := fs.Glob(root, "db/migrations/*.sql")
	for _, file := range migrations {
		name := migration.FindStringSubmatch(path.Base(file))
		if name == nil || !slices.Contains(db.owners, name[1]) {
			add("%s: name it 00000_<module>_<change>.sql", file)
			continue
		}
		tokens[file] = inline(scan(read(root, file)))
		for _, c := range creates(tokens[file]) {
			full := c.schema + "." + c.name
			switch {
			case c.kind == "schema" && name[1] != "platform":
				add("%s: create schema %s only in a platform migration", file, c.name)
			case c.kind == "schema" && !slices.Contains(db.owners, c.name):
				add("%s: there is no module %s for schema %[2]s", file, c.name)
			case c.kind == "schema":
				schemas[c.name] = true
			case !slices.Contains(db.owners, c.schema):
				add("%s: write the schema of %s (%s)", file, c.name, name[1])
			case slices.Contains(callable, c.kind):
				db.functions[full] = true
			case db.tables[full] == "" || c.kind == "table": // a view may become a table later
				db.tables[full] = c.kind
			}
		}
	}
	for _, o := range db.owners {
		if !schemas[o] {
			add("no migration creates schema %s", o)
		}
	}

	for _, file := range migrations {
		if tokens[file] == nil {
			continue
		}
		me := migration.FindStringSubmatch(path.Base(file))[1]
		for _, r := range db.references(tokens[file]) {
			shared := r.call && (r.schema == "org" || r.schema == "platform")
			if r.schema != me && !r.foreignKey && !shared {
				add(notYours, file, r.name, r.schema)
			}
		}
		if me != "platform" {
			for _, s := range wholeSchemas(tokens[file]) {
				if s == "public" {
					add("%s: what is in schema public belongs to nobody", file)
				} else if s != me && slices.Contains(db.owners, s) {
					add("%s: schema %s belongs to %[2]s", file, s)
				}
			}
			if what := wholeDatabase(tokens[file]); what != "" {
				add("%s: %s only in a platform migration", file, what)
			}
		}
		hidden(file, me, tokens[file])
	}

	for _, file := range queries(root) {
		me, inModule := moduleOf(file)
		if !inModule {
			me = "platform"
		}
		sql := inline(scan(read(root, file)))
		if first := otherCommand(sql); first != "" {
			add("%s: queries may only read and change rows, not %s", file, first)
			continue
		}
		for _, r := range db.references(sql) {
			kind := db.tables[r.name]
			if r.call {
				kind = "function"
			}
			switch {
			case me == "report" && kind == "view":
			case me == "platform" && r.schema == "org" && r.call: // which shops belong together
			case me == "report" && kind != "":
				add("%s: report reads views only, not %s %s", file, kind, r.name)
			case me != "report" && r.schema != me:
				add(notYours, file, r.name, r.schema)
			case me != "report" && (r.inText || db.tables[me+"."+me] != ""):
				// 'stock.lot_id_seq' has no create of its own, and sale.id is a column when
				// there is a table sale.sale. sqlc knows whether the column exists.
			case kind == "":
				add("%s: no migration creates %s (if %s is an alias, rename it)", file, r.name, r.schema)
			}
		}
		hidden(file, me, sql)
		if what := wholeDatabase(sql); me != "platform" && what != "" && !setsSearchPath(sql) {
			add("%s: only platform/db may use %s, because it says which shop a transaction is for", file, what)
		}
		if me == "report" && slices.ContainsFunc(sql, func(t token) bool { return t.is("insert", "update", "delete", "merge", "truncate") }) {
			add("%s: report must not write", file)
		}
	}
	return problems
}

func queries(root fs.FS) (files []string) {
	_ = fs.WalkDir(root, "internal", func(file string, _ fs.DirEntry, err error) error {
		if err == nil && path.Base(file) == "queries.sql" {
			files = append(files, file)
		}
		return nil
	})
	return files
}

// otherCommand returns the first word of a statement that does more than read and change rows.
func otherCommand(sql []token) string {
	for i, t := range sql {
		if (i == 0 || sql[i-1] == token{word, ";"}) && !t.is(";", "(", "select", "insert", "update", "delete", "merge", "with", "values") {
			return t.text
		}
	}
	return ""
}

// wholeDatabase returns the first command that reaches further than one schema.
func wholeDatabase(sql []token) string {
	for i, t := range sql {
		rest := sql[i+1:]
		next := func(n int, words ...string) bool { return n < len(rest) && rest[n].is(words...) }
		if t.is("create", "alter", "drop") {
			for next(0, "or", "replace", "trusted", "procedural") {
				rest = rest[1:]
			}
		}
		switch {
		case t.kind != text && (t.text == "set_config" && next(0, "(") || t.text == "pg_settings"):
			return t.text
		case t.is("set") && (starts(sql, i) || inFunctionOptions(sql, i)):
			for next(0, "local", "session") {
				rest = rest[1:]
			}
			if len(rest) > 0 {
				name := strings.ToLower(rest[0].text)
				if len(rest) > 2 && next(1, ".") {
					name += "." + strings.ToLower(rest[2].text)
				}
				if strings.HasPrefix(name, "pf.") || // the scope: pf.shop_id
					slices.Contains([]string{"role", "authorization", "session_authorization", "session_replication_role"}, name) {
					return "set " + name
				}
			}
		case !starts(sql, i): // role may be the name of a column
		case t.is("create", "alter", "drop", "reassign") && (next(0, "role", "user", "group", "owned", "database", "system",
			"publication", "subscription", "extension", "server", "tablespace", "event", "language") || next(0, "foreign") && next(1, "data")):
			return t.text + " " + rest[0].text
		case t.is("alter") && next(0, "default") && next(1, "privileges"):
			return "alter default privileges"
		case t.is("grant", "revoke"):
			// grant select on sale.sale to a, but grant a to b
			end := slices.IndexFunc(rest, func(t token) bool { return t.is("on", "to", "from", ";") })
			if end >= 0 && rest[end].is("to", "from") {
				return t.text + " a role"
			}
			if end >= 0 && next(end+1, "database", "parameter", "tablespace", "language", "foreign") {
				return t.text + " on " + rest[end+1].text
			}
		}
	}
	return ""
}

// starts reports whether a statement begins at i, also inside a function.
func starts(sql []token, i int) bool {
	return i == 0 || i > 0 && sql[i-1].is(";", "begin", "atomic", "then", "else", "loop") ||
		i > 1 && sql[i-1].is(">") && sql[i-2].is(">") // <<label>>
}

// inFunctionOptions reports whether i is in a create or alter function, before or after its body.
func inFunctionOptions(sql []token, i int) bool {
	for bodies := 0; i > 0; i-- {
		switch before := sql[i-1]; {
		case before.kind == shut:
			bodies++
		case bodies > 0:
			if before.kind == open {
				bodies--
			}
		case before.is(";", "atomic"):
			return false
		case before.is("create", "alter", "replace") && sql[i].is("function", "procedure", "routine"):
			return true
		}
	}
	return false
}

type created struct{ kind, schema, name string }

var callable = []string{"function", "procedure", "aggregate"}

// creates finds what the SQL creates, and the new name of what it renames.
func creates(sql []token) (found []created) {
	for i := range sql {
		if !sql[i].is("create", "alter") {
			continue
		}
		rest := sql[i+1:]
		skip := func(words ...string) {
			for len(rest) > 0 && rest[0].is(words...) {
				rest = rest[1:]
			}
		}
		skip("or", "replace", "unlogged", "materialized", "recursive", "foreign")
		if len(rest) == 0 || !rest[0].is("schema", "table", "view", "function", "procedure", "aggregate", "sequence", "type", "domain",
			"collation", "conversion", "statistics", "operator", "text") {
			continue
		}
		c := created{kind: rest[0].text}
		rest = rest[1:]
		switch c.kind {
		case "operator":
			skip("class", "family")
		case "text":
			skip("search", "configuration", "dictionary", "parser", "template")
		}
		skip("if", "not", "exists", "only")
		if len(rest) == 0 || c.kind == "statistics" && rest[0].is("on", "(") {
			continue
		}
		c.name = rest[0].text
		if len(rest) > 2 && rest[1].is(".") {
			c.schema, c.name = c.name, rest[2].text
		}
		if sql[i].is("alter") {
			to := slices.IndexFunc(rest, func(t token) bool { return t.is("rename", ";") })
			if c.kind == "schema" || c.schema == "" || to < 0 || to+2 >= len(rest) || !rest[to].is("rename") || !rest[to+1].is("to") {
				continue
			}
			c.name = rest[to+2].text
		}
		found = append(found, c)
	}
	return found
}

// database is what the migrations create. A table and a function may have the same name.
type database struct {
	owners    []string
	tables    map[string]string // stock.lot: table, sale.sale_day: view
	functions map[string]bool
}

type reference struct {
	schema, name string
	foreignKey   bool // references stock.lot
	call         bool // org.shop() is run, not created, changed or opened to others
	inText       bool
}

// references finds every schema.name where schema is a module's. In a string it is one when
// that name exists or the string is used as a name: 'sale.view' may be a permission.
func (db database) references(sql []token) (found []reference) {
	for i, t := range sql {
		if t.kind == text {
			for _, r := range db.references(scan(t.text)) {
				r.inText = true
				if db.tables[r.name] != "" || db.functions[r.name] || usedAsName(sql, i) {
					found = append(found, r)
				}
			}
			continue
		}
		if i+2 >= len(sql) || !sql[i+1].is(".") || !slices.Contains(db.owners, t.text) {
			continue
		}
		r := reference{schema: t.text, name: t.text + "." + sql[i+2].text}
		r.foreignKey = i > 0 && sql[i-1].is("references")
		r.call = db.functions[r.name] && i+3 < len(sql) && sql[i+3].is("(") && !isTarget(sql, i)
		found = append(found, r)
	}
	return found
}

// usedAsName reports whether the string is a table or sequence: nextval('stock.lot_id_seq').
func usedAsName(sql []token, i int) bool {
	at := func(i int, words ...string) bool { return i >= 0 && i < len(sql) && sql[i].is(words...) }
	isReg := func(i int) bool {
		if at(i, "pg_catalog") {
			i += 2
		}
		return at(i, "regclass", "regproc", "regprocedure", "regtype", "regoper", "regoperator", "regcollation", "regconfig", "regdictionary")
	}
	before, after := i-1, i+1
	for at(before, "(") {
		before--
	}
	for at(after, ")") {
		after++
	}
	return at(before, "nextval", "setval", "currval", "pg_get_serial_sequence", "to_regclass") || isReg(i-1) ||
		at(after, "as") && isReg(after+1) || at(after, ":") && isReg(after+2)
}

// isTarget reports whether the statement works on the name at i instead of calling it as a function.
func isTarget(sql []token, i int) bool {
	if i > 0 && sql[i-1].is("into", "table", "view", "copy", "only", "exists", "of", "collation") {
		return true
	}
	if i > 1 && sql[i-1].is("function", "procedure", "routine", "aggregate") {
		return !sql[i-2].is("execute")
	}
	for ; i > 0 && !sql[i-1].is(";"); i-- {
		switch before, t := sql[i-1], sql[i]; {
		case before.is("grant", "revoke"),
			before.is("drop") && t.is("function", "procedure", "routine", "aggregate"),
			before.is("create", "unique") && t.is("index"):
			return true
		}
	}
	return false
}

// wholeSchemas finds the schemas that a statement names as a whole: drop schema stock.
func wholeSchemas(sql []token) (found []string) {
	for i := range sql {
		if !sql[i].is("schema") {
			continue
		}
		rest := sql[i+1:]
		for len(rest) > 0 && rest[0].is("if", "not", "exists") {
			rest = rest[1:]
		}
		for len(rest) > 0 && rest[0].kind != text {
			found = append(found, rest[0].text)
			if len(rest) < 3 || !rest[1].is(",") {
				break
			}
			rest = rest[2:]
		}
	}
	return found
}

// setsSearchPath also finds set schema 'stock', which does the same, and both inside a string.
func setsSearchPath(sql []token) bool {
	for i, t := range sql {
		next := func(n int) token {
			if i+n < len(sql) {
				return sql[i+n]
			}
			return token{}
		}
		switch {
		case t.kind == text && setsSearchPath(scan(t.text)):
			return true
		case t.is("schema") && next(1).kind == text && next(1).text != "":
			return true
		case strings.EqualFold(t.text, "search_path") && (!next(1).is("=", "to") || next(2) != (token{text, ""}) || next(3).is(",")):
			return true
		}
	}
	return false
}

// inline puts SQL that is written as a string where it runs: execute '...', do '...' and the
// body of a function after as.
func inline(sql []token) (all []token) {
	for i, t := range sql {
		before := i - 1
		if before > 1 && sql[before-1].is("language") { // do language plpgsql '...'
			before -= 2
		}
		for before > 0 && (sql[before].is("(", "format") || sql[before].is(".", "pg_catalog") && sql[before+1].is(".", "format")) {
			before--
		}
		if t.kind == text && before >= 0 && sql[before].is("execute", "as", "do") {
			all = append(all, token{open, ";"})
			all = append(all, inline(scan(t.text))...)
			all = append(all, token{shut, ";"})
			continue
		}
		all = append(all, t)
	}
	return all
}

type kind int

const (
	word   kind = iota // a name or keyword in lower case, or a single sign
	quoted             // "a name"
	text               // 'a string'
	open               // where SQL in a string or in $$ begins. It separates statements like a ;
	shut               // where it ends
)

type token struct {
	kind kind
	text string
}

func (t token) is(words ...string) bool {
	return t.kind != quoted && t.kind != text && slices.Contains(words, t.text)
}

var lexemes = regexp.MustCompile(`(?is)^(?:(--[^\n\r]*|[\s\v]+)|e'((?:\\.|''|[^'\\])*)'?|'((?:''|[^'])*)'?|"((?:""|[^"])*)"?|(\$(?:[a-z_\x{80}-\x{10ffff}][\w\x{80}-\x{10ffff}]*)?\$)|([\w\x{80}-\x{10ffff}][\w$\x{80}-\x{10ffff}]*|.))`)

var escape = regexp.MustCompile(`(?s)\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([0-7]{1,3})|(.))`)

// unescape reads the inside of an E'string'.
func unescape(s string) string {
	return escape.ReplaceAllStringFunc(s, func(e string) string {
		m := escape.FindStringSubmatch(e)
		if m[5] != "" {
			if strings.Contains("bfnrt", m[5]) {
				return " "
			}
			return m[5]
		}
		base := 16
		if m[4] != "" {
			base = 8
		}
		n, _ := strconv.ParseInt(m[1]+m[2]+m[3]+m[4], base, 32)
		return string(rune(n))
	})
}

// scan splits SQL into tokens without its comments. The body of a $$function$$ is SQL too.
func scan(sql string) (tokens []token) {
	newLine := false
	for sql != "" {
		if strings.HasPrefix(sql, "/*") {
			sql = afterComment(sql)
			continue
		}
		m := lexemes.FindStringSubmatchIndex(sql)
		group := func(n int) (string, bool) {
			if m[2*n] < 0 {
				return "", false
			}
			return sql[m[2*n]:m[2*n+1]], true
		}
		rest := sql[m[1]:]
		if blank, ok := group(1); ok {
			newLine = newLine || strings.ContainsAny(blank, "\n\r")
			sql = rest
			continue
		}
		if s, ok := group(2); ok {
			tokens = append(tokens, token{text, unescape(strings.ReplaceAll(s, "''", "'"))})
		} else if s, ok := group(3); ok {
			tokens = append(tokens, token{text, strings.ReplaceAll(s, "''", "'")})
		} else if s, ok := group(4); ok {
			tokens = append(tokens, token{quoted, strings.ReplaceAll(s, `""`, `"`)})
		} else if tag, ok := group(5); ok {
			var body string
			body, rest, _ = strings.Cut(rest, tag)
			tokens = append(tokens, token{open, ";"})
			tokens = append(tokens, scan(body)...)
			tokens = append(tokens, token{shut, ";"})
		} else if s, ok := group(6); ok {
			tokens = append(tokens, token{word, strings.ToLower(s)})
		}
		// 'a' 'b' on two lines is one string
		if n := len(tokens); newLine && n > 1 && tokens[n-1].kind == text && tokens[n-2].kind == text {
			tokens = append(tokens[:n-2], token{text, tokens[n-2].text + tokens[n-1].text})
		}
		sql, newLine = rest, false
	}
	return tokens
}

// afterComment skips a /* comment */, which may hold others.
func afterComment(sql string) string {
	depth := 0
	for i := 0; i+1 < len(sql); i++ {
		switch sql[i : i+2] {
		case "/*":
			depth++
			i++
		case "*/":
			depth--
			i++
		}
		if depth == 0 {
			return sql[i+1:]
		}
	}
	return ""
}

func read(root fs.FS, file string) string {
	b, err := fs.ReadFile(root, file)
	if err != nil {
		panic(err) // the name came from this same file system
	}
	return string(b)
}
