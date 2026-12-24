package boundaries

import (
	"os"
	"os/exec"
	"strings"
	"testing"
	"testing/fstest"
)

// TestRepository checks this repository.
func TestRepository(t *testing.T) {
	text, err := os.ReadFile("modules.txt")
	if err != nil {
		t.Fatal(err)
	}
	m, problems := ParseModules(string(text))
	list := exec.Command("go", "list", "-f", `{{.ImportPath}}{{range .Imports}} {{.}}{{end}}{{range .TestImports}} {{.}}{{end}}`, "./...")
	list.Dir = "../.."
	list.Stderr = os.Stderr
	out, err := list.Output()
	if err != nil {
		t.Fatal(err)
	}
	problems = append(problems, CheckImports(m, strings.Split(string(out), "\n"))...)
	problems = append(problems, CheckSeen(strings.Split(string(out), "\n"))...)
	problems = append(problems, CheckSQL(m, os.DirFS("../.."))...)
	for _, p := range problems {
		t.Error(p)
	}
}

const modules = "org:\nstock: org\nsale: org stock\nreport: org\n"

// expect fails unless there is exactly one problem and it contains want, or none when want is "".
func expect(t *testing.T, problems []string, want string) {
	t.Helper()
	got := strings.Join(problems, "\n")
	if want == "" && got != "" || want != "" && (len(problems) != 1 || !strings.Contains(got, want)) {
		t.Errorf("want %q, got %q", want, got)
	}
}

func TestModulesOrder(t *testing.T) {
	_, problems := ParseModules("stock: sale\nsale:\n")
	expect(t, problems, "not sale")
}

func TestCheckImports(t *testing.T) {
	m, _ := ParseModules(modules)
	p := repo + "internal/"
	for _, c := range []struct{ name, line, want string }{
		{"listed", p + "modules/sale " + p + "modules/stock " + p + "platform/db fmt", ""},
		{"own internals", p + "modules/sale " + p + "modules/sale/internal/saledb", ""},
		{"not listed", p + "modules/stock " + p + "modules/sale", "stock must not call sale"},
		{"not registered", p + "modules/gift fmt", "add module gift"},
		{"module uses server", p + "modules/sale " + p + "server", "not internal/server"},
		{"platform uses module", p + "platform/db " + p + "modules/org", "platform must not know"},
		{"platform uses migrations", p + "platform/db " + repo + "db", ""},
		{"server uses modules", p + "server " + p + "modules/sale", ""},
	} {
		t.Run(c.name, func(t *testing.T) { expect(t, CheckImports(m, []string{c.line}), c.want) })
	}
}

func TestCheckSeen(t *testing.T) {
	main, server := repo+"cmd/pharmaflow", repo+"internal/server"
	expect(t, CheckSeen([]string{main + " fmt " + server, server + " fmt", ""}), "")
	for _, hidden := range []string{"cmd/pharmaflow/testdata/x", "internal/server/_x", "spikes/y"} {
		expect(t, CheckSeen([]string{main + " " + server + " " + repo + hidden, server}), "no lint or test looks into "+repo+hidden)
	}
}

func TestCheckSQL(t *testing.T) {
	m, _ := ParseModules(modules)
	for _, c := range []struct{ name, module, sql, want string }{
		{"own table", "stock", "update app.lot set qty = 1", ""},
		{"own table in a with", "stock", "with old as (select * from app.lot) select * from old", ""},
		{"writes another module's table", "sale", "update app.lot set qty = 1", "belongs to stock"},
		{"reads another module's table", "sale", "select * from app.sale s join app.lot l on true", "belongs to stock"},
		{"unknown table", "stock", "select * from app.lott", "no migration creates"},
		{"report reads a view", "report", "select * from app.sale_day", ""},
		{"report reads a table", "report", "select * from app.sale", "views only"},
		{"report writes", "report", "delete from app.sale_day", "must not write"},
		{"only a comment", "sale", "select * from app.sale -- not app.lot", ""},
		{"locking its own rows", "stock", "select * from app.lot for update", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			expect(t, CheckSQL(m, fstest.MapFS{
				"db/migrations/00001_platform_schemas.sql":                                  {Data: []byte("create schema app;")},
				"db/migrations/00002_stock_lots.sql":                                        {Data: []byte("create table app.lot (qty bigint);")},
				"db/migrations/00003_sale_bills.sql":                                        {Data: []byte("create table app.sale (id uuid);\ncreate view app.sale_day as select 1;")},
				"internal/modules/" + c.module + "/internal/" + c.module + "db/queries.sql": {Data: []byte(c.sql)},
			}), c.want)
		})
	}
}

func TestMigrationNames(t *testing.T) {
	m, _ := ParseModules(modules)
	expect(t, CheckSQL(m, fstest.MapFS{"db/migrations/00001_gift_cards.sql": {}}), "name it")
	expect(t, CheckSQL(m, fstest.MapFS{"db/migrations/00001_stock_lots.sql": {Data: []byte("create table lot ();")}}), "write the schema")
}
