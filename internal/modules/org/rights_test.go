package org

import (
	"crypto/sha256"
	"fmt"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

const document = "../../../docs/design/03-screens-permissions.md"

// compared is the SHA-256 of the table and its notes in the document, as this test saw them last. A change of only a
// document does not run the tests in Go. web/src/app/rights.test.ts, which always runs, sends the author here.
const compared = "fd1150a837d6721b4c46d8a9cc80673efb00ab834b95a89bd480dd780c20042a"

// What a cell of the table means: the rights of its line that the role has. A word that is not here fails.
var words = map[string][]Right{
	"ดู":     {"view-drug-register"},
	"ดู ¹":   {"view-drug-register"}, // the note is about the rest of the line
	"ยอดขาย": {"view-sales-today", "view-sales-report"},
	"วันนี้": {"view-sales-today"},
	"แพ้ยาเท่านั้น": {"view-allergies"},
	"– ²": {"open-health-when-needed"},
}

// The notes, word for word. Whoever changes one reads what the code does with it, and then changes it here.
var notes = map[string]string{
	"¹": "ต้องมีเลขใบประกอบวิชาชีพในทะเบียน ระบบจึงให้สิทธิ์กลุ่มนี้ เปิดให้คนที่ไม่ใช่เภสัชกรไม่ได้",
	"²": "เปิดได้เมื่อจำเป็น ทุกครั้งลงบันทึกการเข้าถึง",
	"³": "เจ้าของเปิดหน้าค่าตั้ง แล้วเภสัชกรใส่ PIN ([02](02-flows-rules.md) ข้อ 12)",
	"⁴": `เฉพาะนิติบุคคลที่เป็นนายจ้าง · ใบรับรองแพทย์และเหตุผลการลาเห็นเฉพาะเจ้าของกับคนที่ลา · ยอดค่าแรงในหน้าค่าใช้จ่ายและกำไรสุทธิเห็นเฉพาะคนที่มีสิทธิ์ดูค่าแรง "เห็นทุนและกำไร" ของเภสัชกรคือกำไรขั้นต้น · สลิปดูได้ตอนออนไลน์เท่านั้น ไม่เก็บในเครื่อง และปิดเมื่อล็อกจอหรือเปลี่ยนคน · [ADR 0029](../adr/0029-small-shop-payroll.md)`,
}

var link = regexp.MustCompile(`\[([^\]]*)\]\([^)]*\)`)

type row struct {
	text  string
	notes string // the marks after the text
	cells []string
}

// part is what the document says before the next heading.
func part(doc string) string {
	_, doc, _ = strings.Cut(doc, "\n## 3. ")
	return regexp.MustCompile(`\n##+ `).Split(doc, 2)[0]
}

// section reads the table of rights and its notes.
func section(doc string) (rows []row, found map[string]string) {
	found = map[string]string{}
	doc = part(doc)
	for l := range strings.Lines(doc) {
		l = strings.TrimSpace(l)
		if cells := strings.Split(strings.Trim(l, "|"), "|"); strings.HasPrefix(l, "|") && !strings.HasPrefix(l, "|---") {
			for i := range cells {
				cells[i] = strings.TrimSpace(cells[i])
			}
			text := link.ReplaceAllString(strings.ReplaceAll(cells[0], "**", ""), "$1")
			plain := strings.TrimRight(text, " ¹²³⁴")
			rows = append(rows, row{plain, strings.TrimSpace(text[len(plain):]), cells[1:]})
		}
		for mark := range notes {
			if rest, ok := strings.CutPrefix(l, mark+" "); ok {
				found[mark] = rest
			}
		}
	}
	return rows, found
}

// lines are the same on Windows, as in rights.test.ts.
func lines(text string) string { return strings.ReplaceAll(text, "\r\n", "\n") }

// differences between the document and the code.
func differences(doc string) (wrong []string) {
	rows, found := section(doc)
	if !maps.Equal(found, notes) {
		wrong = append(wrong, "the notes under the table")
	}
	if len(rows) == 0 || !slices.Equal(append([]string{rows[0].text}, rows[0].cells...), []string{"สิทธิ์", "เจ้าของ", "เภสัชกร", "ผู้ช่วย", "บัญชี"}) {
		return append(wrong, "the head of the table")
	}
	if rows = rows[1:]; len(rows) != len(table) {
		return append(wrong, fmt.Sprintf("%d lines in the document, %d in the code", len(rows), len(table)))
	}
	for i, l := range table {
		if rows[i].text != l.text {
			wrong = append(wrong, fmt.Sprintf("line %d is %q in the document and %q in the code", i+1, rows[i].text, l.text))
			continue
		}
		if len(rows[i].cells) != len(Roles) {
			wrong = append(wrong, l.text+": number of cells")
			continue
		}
		var limits Limit
		for _, r := range l.rights {
			limits |= r.limits
			if r.limits&Licensed != 0 && !slices.Equal(r.roles, of(Pharmacist)) {
				wrong = append(wrong, fmt.Sprintf("%s: %s needs a licence, and another role has it", l.text, r.id))
			}
		}
		for j, role := range Roles {
			var has []Right
			for _, r := range l.rights {
				if slices.Contains(r.roles, role) {
					has = append(has, r.id)
				}
			}
			cell := rows[i].cells[j]
			var want []Right
			switch meaning, isWord := words[cell]; {
			case cell == "✓", cell == "✓ ³": // every part of the line, but for what is there because one may not
				for _, r := range l.rights {
					if r.id != "open-health-when-needed" {
						want = append(want, r.id)
					}
				}
			case cell == "–", cell == "– ¹":
			case isWord:
				want = meaning
			default:
				want = []Right{"?"}
			}
			if !slices.Equal(has, want) {
				wrong = append(wrong, fmt.Sprintf("%s, %s: the document says %q and the code gives %v", l.text, role, cell, has))
			}
			// A note belongs to the line, whichever role shows it.
			for mark, limit := range map[string]Limit{"¹": Licensed, "³": OwnerOpens} {
				shown := map[string]Role{"¹": Owner, "³": Pharmacist}[mark] == role
				if strings.Contains(cell, mark) != (shown && limits&limit != 0) {
					wrong = append(wrong, fmt.Sprintf("%s, %s: note %s", l.text, role, mark))
				}
			}
		}
		if (rows[i].notes == "⁴") != (limits&Employer != 0) || rows[i].notes != "" && rows[i].notes != "⁴" {
			wrong = append(wrong, l.text+": note ⁴")
		}
		if strings.Contains(l.text, "(ยกเว้นของตัวเอง)") != (limits&NotOwn != 0) {
			wrong = append(wrong, l.text+": not for oneself")
		}
		if (strings.Contains(l.text, "ลงบันทึกทุกครั้ง") || slices.Contains(rows[i].cells, "– ²")) != (limits&Logged != 0) {
			wrong = append(wrong, l.text+": logged")
		}
	}
	return wrong
}

func TestTableIsTheDocument(t *testing.T) {
	text, err := os.ReadFile(document)
	if err != nil {
		t.Fatal(err)
	}
	doc := lines(string(text))
	if lines(strings.ReplaceAll(doc, "\n", "\r\n")) != doc {
		t.Error("SYS-02/S1 a copy of the document on Windows is another document")
	}
	seen := strings.Join(slices.DeleteFunc(strings.Split(part(doc), "\n"), func(l string) bool { return !strings.HasPrefix(l, "|") && notes[strings.SplitN(l, " ", 2)[0]] == "" }), "\n")
	if hash := fmt.Sprintf("%x", sha256.Sum256([]byte(seen))); hash != compared {
		t.Errorf("SYS-02/S1 the document changed. When nothing else fails here, write compared = %q", hash)
	}
	for _, w := range differences(doc) {
		t.Error("SYS-02/S1", w)
	}
	// The comparison itself: any other text in any cell must be found.
	all, cells := strings.Split(doc, "\n"), 0
	for n, l := range all {
		if !strings.HasPrefix(l, "| ") || !slices.ContainsFunc(table, func(want line) bool {
			got, _ := section("\n## 3. x\n" + l)
			return got[0].text == want.text
		}) {
			continue
		}
		parts := strings.Split(l, "|")
		for i := 1; i <= 1+len(Roles); i++ {
			for _, other := range []string{"✓", "–", "– ¹", "– ²", "✓ ³", "ดู", "ดู ¹", "ยอดขาย", "วันนี้", "แพ้ยาเท่านั้น", "ใหม่", ""} {
				if strings.TrimSpace(parts[i]) == other {
					continue
				}
				changed := slices.Clone(parts)
				changed[i] = " " + other + " "
				copied := slices.Clone(all)
				copied[n] = strings.Join(changed, "|")
				if len(differences(strings.Join(copied, "\n"))) == 0 {
					t.Errorf("SYS-02/S1 nobody notices %q instead of %q in: %s", other, parts[i], l)
				}
			}
			cells++
		}
	}
	if want := len(table) * (1 + len(Roles)); cells != want {
		t.Errorf("SYS-02/S1 tried %d cells of %d", cells, want)
	}
	for _, c := range []struct{ old, changed string }{
		{"\n| อนุมัติสั่งซื้อ | ✓ | – | – | – |", ""},
		{"ดูสลิปของตัวเอง ⁴", "ดูสลิปของตัวเอง"},
		{"\n² เปิดได้เมื่อจำเป็น", "\n² เปิดได้เสมอ"},
	} {
		if other := strings.Replace(doc, c.old, c.changed, 1); other == doc || len(differences(other)) == 0 {
			t.Errorf("SYS-02/S1 nobody notices without %q", c.old)
		}
	}
}

func TestRightsOfRoles(t *testing.T) {
	ids := func(roles ...Role) (all []Right) {
		for id, r := range known {
			if slices.ContainsFunc(roles, func(role Role) bool { return slices.Contains(r.roles, role) }) {
				all = append(all, id)
			}
		}
		slices.Sort(all)
		return all
	}
	work := func(roles ...Role) (all []staffRole) {
		for _, r := range roles {
			all = append(all, staffRole{role: r})
		}
		return all
	}
	for _, c := range []struct {
		name string
		p    person
		want []Right
	}{
		{"owner", person{roles: work(Owner)}, ids(Owner)},
		{"pharmacist", person{roles: work(Pharmacist), licensed: true}, ids(Pharmacist)},
		{"assistant", person{roles: work(Assistant)}, ids(Assistant)},
		{"accountant", person{roles: work(Accountant)}, ids(Accountant)},
		{"owner who is a pharmacist", person{roles: work(Owner, Pharmacist), licensed: true}, ids(Owner, Pharmacist)},
		{"no role left, whatever was given", person{given: []Right{"sell"}, licensed: true}, nil},
		{"a right that is gone from the program", person{roles: work(Accountant), given: []Right{"old-right"}}, ids(Accountant)},
	} {
		if got := slices.Sorted(maps.Keys(c.p.rights())); !slices.Equal(got, c.want) {
			t.Errorf("SYS-02/S2 %s: got %v\nwant %v", c.name, got, c.want)
		}
	}
	for id, r := range known {
		given := person{roles: work(Accountant), given: []Right{id}}
		if got := given.rights()[id] != ""; got != (r.limits&Licensed == 0) {
			t.Errorf("SYS-02/S5 %s for somebody without a licence number: %v", id, got)
		}
		if given.licensed = true; given.rights()[id] == "" {
			t.Errorf("SYS-02/S3 %s was given and is not there", id)
		}
		if taken := (person{roles: work(Roles...), licensed: true, taken: []Right{id}}).rights(); taken[id] != "" || len(taken) != len(known)-1 {
			t.Errorf("SYS-02/S3 %s was taken: %v", id, taken)
		}
	}
	listed := 0
	for _, l := range table {
		listed += len(l.rights)
	}
	if listed != len(known) {
		t.Error("SYS-02/S1 two rights have the same id")
	}
}
