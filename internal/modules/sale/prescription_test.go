package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// Everybody here is made up, and so is the number.
const (
	ofPatient, atHome, ofPrescriber, atWork = "ผู้ป่วยสมมติ", "บ้านเลขที่สมมติ", "ผู้สั่งสมมติ", "ที่ทำงานสมมติ"
	paperNo                                 = "RXNOSAMMUT"

	inPaper = `{"lines":[2,1],"patientName":"` + ofPatient + `","patientYears":40,"patientMonths":null,"patientAddress":"` + atHome + `","prescriberName":"` + ofPrescriber + `","prescriberProfession":"dentist","prescriberPlace":"` + atWork + `","prescriptionNo":"` + paperNo + `"}`
	asKept  = "1+2|ผู้ป่วยสมมติ|40|-|บ้านเลขที่สมมติ|ผู้สั่งสมมติ|dentist|ที่ทำงานสมมติ|RXNOSAMMUT"

	// paperRows is of each: the event of the bill, what it says, and whether it is late. x: it could not be read.
	paperRows = `select concat_ws('|', ltrim(right(bill_event_id::text, 2), '0'), case when is_readable then concat_ws('|', array_to_string(lines, '+'), coalesce(patient_name, '-'), coalesce(patient_years::text, '-'), coalesce(patient_months::text, '-'), coalesce(patient_address, '-'),
		coalesce(prescriber_name, '-'), coalesce(prescriber_profession, '-'), coalesce(prescriber_place, '-'), coalesce(prescription_no, '-')) else 'x' end, case when is_late then 'late' end) from sale.sale_prescription order by id`
)

// beside is a bill with more at its end.
func beside(bill, more string) string { return strings.TrimSuffix(bill, "}") + "," + more + "}" }

// tellsNobody looks for what the prescription says in all that is kept or shown besides it.
func (s shop) tellsNobody(t *testing.T, scenario string) {
	t.Helper()
	for _, text := range []string{ofPatient, atHome, ofPrescriber, atWork, paperNo} {
		equal(t, scenario+" nowhere else: "+text, s.rows(t, fmt.Sprintf(notApart, text)), "0 0 0 0")
	}
	shown := body(s.page(t, manager, nil))
	for id := range strings.SplitSeq(s.rows(t, "select id::text from sale.sale order by id"), ", ") {
		var bill int64
		if _, err := fmt.Sscan(id, &bill); err == nil {
			shown += body(s.details(t, manager, bill))
		}
	}
	for _, text := range []string{ofPatient, atHome, ofPrescriber, atWork, paperNo} {
		if strings.Contains(shown, text) {
			t.Errorf("%s the bill or the queue tells %s", scenario, text)
		}
	}
}

func TestPrescriptionComesWithTheBill(t *testing.T) {
	s := setup(t)
	plain := func(n int) string { return body(bill(n, pieces(1, 1), pieces(1, 2))) }
	first := s.send(t, 1, event(1), "1", beside(plain(1), `"prescription":`+inPaper))
	equal(t, "POS-07/S51 apart from the bill", s.rows(t, paperRows), "1|"+asKept)
	equal(t, "POS-07/S51 whose, which device and when", s.rows(t, "select concat_ws(' ', shop_id, device_id, staff_id, created_at > now() - interval '5 minutes') from sale.sale_prescription"), "1 1 1 t")
	again := s.send(t, 1, event(2), "2", plain(2))
	count := func(answer string, n int) string {
		return fmt.Sprintf(`{"result":"recorded","billId":%d,"checks":%s}`, n, answer)
	}
	all := "select count(*)::text from sale.sale_check where sale_id = %d"
	equal(t, "POS-07/S51 the same answer as without, but for how many reasons", first+again, count(s.rows(t, fmt.Sprintf(all, 1)), 1)+count(s.rows(t, fmt.Sprintf(all, 2)), 2))
	equal(t, "POS-07/S63 the bill says nothing of it", s.rows(t, "select string_agg(sale_id::text, ' ') from sale.sale_check where why = 'prescription_other'"), "1")
	checks := "select coalesce(string_agg(why, ' ' order by why, line_id), 'none') from sale.sale_check where why <> 'prescription_other' and sale_id = %d"
	equal(t, "POS-07/S51 the other reasons to look are the same as without", s.rows(t, fmt.Sprintf(checks, 1)), s.rows(t, fmt.Sprintf(checks, 2)))

	little := `"PRESCRIPTION":{"lines":[1],"patientName":" ","patientYears":0,"patientMonths":3,"patientAddress":"","prescriberName":null,"prescriberProfession":null,"prescriberPlace":"\u0000","prescriptionNo":null}`
	s.send(t, 1, event(3), "3", beside(plain(3), little))
	equal(t, "POS-07/S51 POS-07/S53 what is not known is null, and another case of the name is read", s.rows(t, paperRows), "1|"+asKept+", 3|1|-|0|3|-|-|-|-|-")
	s.send(t, 1, event(4), "4", beside(plain(4), `"prescription":null`))
	equal(t, "POS-07/S56 null is none", s.rows(t, "select count(*)::text from sale.sale_prescription"), "2")
	equal(t, "POS-07/S56 no bill waits", s.rows(t, "select count(*)::text from sale.sale_sent where why is not null"), "0")
	s.tellsNobody(t, "POS-07/S52")

	back, sold := twice(t, func(shop) {})
	other := bill(1, pieces(1, 1))
	other.Seller = new(int64(3))
	back.sendWith(t, sold, 1, event(1), "A", "1", beside(body(other), `"prescription":`+inPaper))
	equal(t, "POS-07/S51 a number that is of somebody else since the restore", back.rows(t, "select is_readable || coalesce(staff_id::text, ' -') from sale.sale_prescription"), "true -")
}

func TestPrescriptionInTheWrongPlace(t *testing.T) {
	said, escaped := `"prescription":`+inPaper, strings.NewReplacer("prescription\"", `\u0070re\u0053cription"`, "patientName", `\u0070atientName`).Replace(`"prescription":`+inPaper)
	quoted, _ := json.Marshal("{" + said + "}")
	deeper, _ := json.Marshal(string(quoted))
	for _, one := range []struct{ what, sent, want string }{
		{"twice", `{"a":1.50,` + said + `,"b":[1,{"c":null}],` + said + `}`, `{"a":1.50,"b":[1,{"c":null}]}`},
		{"twice, in another case", `{` + said + `,"Prescription":1,"a":"x" }`, `{"a":"x"}`},
		{"twice, and null", `{` + said + `,"prescription":null}`, `{}`},
		{"under another field", `{"a":{"PRESCRIPTION":` + inPaper + `,"b":"ก\u0e01"}}`, `{"a":{"b":"ก\u0e01"}}`},
		{"in a line", `{"lines":[{"a":1,` + said + `},[{` + said + `}],2]}`, `{"lines":[{"a":1},[{}],2]}`},
		{"in no object", `[{` + said + `}]`, `[{}]`},
		{"out of its own", `{"a":1,"patientname":"` + ofPatient + `","prescriberName":"` + ofPrescriber + `"}`, `{"a":1}`},
		{"one in its place, and one not", `{` + said + `,"a":{` + said + `}}`, `{"a":{}}`},
		{"written as numbers", `{"a":{` + escaped + `}}`, `{"a":{}}`},
		{"the bill is a text", string(quoted), `"{"`},
		{"a text in a text", `{"a":` + string(deeper) + `}`, `{"a":"\"{\\"}`},
		{"no end", `{"a":1,` + said[:len(said)-60], `{"a":1,`},
		{"no end, written as numbers", `{"a":1,` + escaped[:len(escaped)-60], `{"a":1,`},
		{"two bodies", `{"a":1}{` + said + `}`, `{"a":1}{`},
		{"no end, out of its own", `{"a":1,"patientName" : "` + ofPatient, `{"a":1,`},
	} {
		bill, p := takePrescription([]byte(one.sent))
		equal(t, "POS-07/S53 POS-07/S54 "+one.what, string(bill), one.want)
		if p == nil || !reflect.DeepEqual(*p, prescription{}) {
			t.Errorf("POS-07/S53 POS-07/S54 %s: %+v, want one that could not be read", one.what, p)
		}
	}
	for _, same := range []string{`{"a": "prescription", "prescribed":{"lines":[1]}, "name":"Prescription: x" }`, `{"a":1, "name":"prescription"`, "", "x", `"prescription"`} {
		if bill, p := takePrescription([]byte(same)); string(bill) != same || p != nil {
			t.Errorf("POS-07/S54 %s becomes %s, %+v", same, bill, p)
		}
	}
	for i := range reflect.TypeFor[prescription]().NumField() {
		if name, _, _ := strings.Cut(reflect.TypeFor[prescription]().Field(i).Tag.Get("json"), ","); i > 0 && !strings.Contains(strings.Join(prescriptionNames, " "), name) {
			t.Errorf("POS-07/S53 %s is not taken out of a bill", name)
		}
	}
}

func TestPrescriptionOfWhatIsNoBillYet(t *testing.T) {
	s := setup(t)
	said := `"prescription":` + inPaper
	plain := func(n int) string { return body(bill(n, pieces(1, 1))) }
	s.run(t, "create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on sale.sale_payment for each row execute function public.fail()")
	equal(t, "POS-07/S52 it fails", s.send(t, 1, event(1), "1", beside(plain(1), said)), keptAnswer)
	s.run(t, "drop trigger fail on sale.sale_payment")
	s.send(t, 1, event(1), "1", beside(plain(1), said))
	want := "1|" + asKept
	equal(t, "POS-07/S55 once and not late, when it is a bill", s.rows(t, paperRows), want)

	equal(t, "POS-07/S52 a field is missing", s.send(t, 1, event(2), "2", `{"no":"x",`+said+`}`), keptAnswer)
	s.send(t, 1, event(3), "3", beside(plain(3), `"more":1,`+said))
	equal(t, "POS-07/S54 no end", s.send(t, 1, event(4), "4", beside(plain(4), said[:len(said)-30])), keptAnswer)
	s.send(t, 1, "x", "5", beside(plain(5), said))
	s.send(t, 1, event(6), "6", beside(plain(6), said+`,"customer":{`+said+`}`))
	want += ", 2|" + asKept + ", 3|" + asKept + ", 4|x, 6|x"
	equal(t, "POS-07/S52 every one with an event", s.rows(t, paperRows), want)
	equal(t, "POS-07/S54 what was before it is kept", s.rows(t, "select (length(convert_from(body, 'UTF8')) > 300)::text from sale.sale_sent where event_id::text like '%4'"), "true")

	other := strings.Replace(said, paperNo, paperNo+"2", 1)
	s.send(t, 1, event(1), "1", beside(body(bill(1, pieces(1, 3))), other))
	want += ", 1|" + asKept + "2|late"
	equal(t, "POS-07/S52 POS-07/S55 another bill with its event", s.rows(t, paperRows), want)
	s.tellsNobody(t, "POS-07/S52")
}

func TestPrescriptionAgain(t *testing.T) {
	s := setup(t)
	plain := body(bill(1, pieces(1, 1), pieces(1, 2)))
	s.send(t, 1, event(1), "1", plain)
	late := "1|" + asKept + "|late"
	turned := strings.Replace(strings.Replace(inPaper, `"lines":[2,1],`, "", 1), "{", `{ `, 1)
	turned = beside(turned, `"lines":[1,2]`)
	for what, said := range map[string]string{"after the bill": inPaper, "once more": inPaper, "in another order": turned} {
		equal(t, "POS-07/S55 the bill is the same: "+what, s.send(t, 1, event(1), "1", beside(plain, `"prescription":`+said)), `{"result":"same","billId":1,"checks":`+s.rows(t, "select count(*)::text from sale.sale_check where sale_id = 1")+`}`)
		equal(t, "POS-07/S55 "+what, s.rows(t, paperRows), late)
	}
	numbered := func(n int) string {
		return beside(plain, `"prescription":`+strings.Replace(inPaper, paperNo, fmt.Sprint(paperNo, n), 1))
	}
	for n := 2; n <= mostPrescriptions; n++ {
		s.send(t, 1, event(1), "1", numbered(n))
	}
	count := "select concat_ws(' ', count(*) filter (where is_readable), count(*) filter (where not is_readable)) from sale.sale_prescription"
	equal(t, "POS-07/S55 each of them", s.rows(t, count), "10 0")
	s.send(t, 1, event(1), "1", numbered(2))
	equal(t, "POS-07/S57 one of those", s.rows(t, count), "10 0")
	for n := range 2 {
		s.send(t, 1, event(1), "1", numbered(20+n))
	}
	equal(t, "POS-07/S57 too many", s.rows(t, count), "10 1")
}

func TestPrescriptionThatCannotBeRead(t *testing.T) {
	s := setup(t)
	change := func(old, now string) string { return strings.Replace(inPaper, old, now, 1) }
	long := func(field string, most int) string {
		return change(`"`+field+`"`, `"`+strings.Repeat("ก", most+1)+`"`)
	}
	numbers := "1"
	for n := range mostParts {
		numbers += fmt.Sprint(",", n+2)
	}
	for i, one := range []struct{ what, said string }{
		{"a field more", change("{", `{"diagnosis":"`+ofPatient+`",`)},
		{"a field less", change(`"patientMonths":null,`, "")},
		{"a field twice", change("{", `{"patientYears":1,`)},
		{"a number for a name", change(`"`+ofPatient+`"`, "1")},
		{"a text for an age", change(":40", `:"40"`)},
		{"no object", `"` + ofPatient + `"`},
		{"a list", "[" + inPaper + "]"},
		{"another profession", change("dentist", "nurse")},
		{"too old", change(":40", ":151")},
		{"before birth", change(":40", ":-1")},
		{"too many months", change(`"patientMonths":null`, `"patientMonths":12`)},
		{"no lines", change("[2,1]", "[]")},
		{"lines not known", change("[2,1]", "null")},
		{"a line twice", change("[2,1]", "[2,1,2]")},
		{"line 0", change("[2,1]", "[1,0]")},
		{"half a line", change("[2,1]", "[1.5]")},
		{"too many lines", change("2,1", numbers)},
		{"a long name", long(ofPatient, 200)},
		{"a long address", long(atHome, 500)},
		{"a long name of who prescribed", long(ofPrescriber, 200)},
		{"a long place", long(atWork, 500)},
		{"a long number", long(paperNo, 100)},
		{"too large", change("{", "{"+strings.Repeat(" ", mostPrescription))},
		{"larger than a bill", change(ofPatient, ofPatient+strings.Repeat("x", mostBody))},
	} {
		n := i + 1
		sent := beside(body(bill(n, pieces(1, 1))), `"prescription":`+one.said)
		for range 2 {
			if got := s.send(t, 1, event(n), fmt.Sprint(n), sent); !strings.HasPrefix(got, `{"result":"recorded"`) && !strings.HasPrefix(got, `{"result":"same"`) {
				t.Errorf("POS-07/S56 POS-07/S57 %s: %s", one.what, got)
			}
		}
		equal(t, "POS-07/S56 POS-07/S57 "+one.what, s.rows(t, fmt.Sprintf("select concat_ws(' ', is_readable, coalesce(patient_name, prescriber_name, 'nothing')) from sale.sale_prescription where bill_event_id = '%s'", event(n))), "f nothing")
	}
	equal(t, "POS-07/S56 no bill waits because of it", s.rows(t, "select count(*)::text from sale.sale_sent where why is not null"), "0")
	s.tellsNobody(t, "POS-07/S56")

	for what, sent := range map[string]string{
		"the bill alone is too large": beside(body(bill(91, pieces(1, 1))), `"more":"`+strings.Repeat("x", mostBody)+`","prescription":`+inPaper),
		"all of it is too large":      beside(body(bill(91, pieces(1, 1))), `"prescription":`+change(ofPatient, strings.Repeat("x", mostSent))),
	} {
		equal(t, "POS-07/S57 "+what, s.send(t, 1, event(91), "91", sent), "bill_not_kept")
	}
	equal(t, "POS-07/S57 nothing of those", s.rows(t, "select count(*)::text from sale.sale_prescription where bill_event_id::text like '%91'"), "0")
}

func TestPrescriptionsStay(t *testing.T) {
	s := setup(t)
	s.send(t, 1, event(1), "1", beside(body(bill(1, pieces(1, 1))), `"prescription":`+inPaper))
	for _, sql := range []string{"update sale.sale_prescription set patient_name = 'x'", "delete from sale.sale_prescription"} {
		if err := dbtest.Exec(t, s.pool, sql); err == nil || !strings.Contains(err.Error(), "a bill stays as it is") {
			t.Errorf("POS-07/S58 %s: %v", sql, err)
		}
	}
	s.run(t, "insert into org.shop (legal_entity_id, name) values (1, 'สาขาสมมติ')") // and shop 2 is of another legal entity
	for shop, want := range map[int64]string{1: "1", 2: "0", 3: "0"} {
		var n string
		if err := dbtest.Read(t, s.db, db.Actor{Shop: shop, Staff: 1}, func(ctx context.Context, r db.Reader) error {
			return r.QueryRow(ctx, "select count(*)::text from sale.sale_prescription").Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		equal(t, fmt.Sprint("POS-07/S58 shop ", shop), n, want)
	}
	s.run(t, "create function public.fail() returns trigger language plpgsql as $$ begin raise exception '%', new.patient_name; end $$; create trigger fail before insert on sale.sale_prescription for each row execute function public.fail()")
	before := s.rows(t, "select concat_ws(' ', (select count(*) from sale.sale), (select count(*) from sale.sale_sent))")
	s.send(t, 1, event(2), "2", beside(body(bill(2, pieces(1, 1))), `"prescription":`+inPaper))
	equal(t, "POS-07/S59 nothing of it is kept", s.rows(t, "select concat_ws(' ', (select count(*) from sale.sale), (select count(*) from sale.sale_sent))"), before)
}

func TestThePrescriptionInTheExample(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/sent-bill.json")
	var file struct{ Prescription json.RawMessage }
	if err := errors.Join(err, json.Unmarshal(text, &file)); err != nil {
		t.Fatal(err)
	}
	if p := readPrescription(file.Prescription); len(p.Lines) == 0 || p.PrescriberName == nil || p.Profession == nil {
		t.Errorf("POS-07/S51 %s is not read: %+v", file.Prescription, p)
	}
}

const keptWhys = "select coalesce(string_agg(why, ' ' order by id), '') from sale.sale_sent where why is not null"

func TestPrescriptionInWhatIsNoJSON(t *testing.T) {
	s := withClosers(t)
	whole := body(bill(1, pieces(1, 1))) // and it goes on after that
	for range 2 {
		equal(t, "POS-07/S74 what is left is a whole bill", s.send(t, 1, event(1), "1", whole+`"prescription":`+inPaper+`,"lines":[]}`), keptAnswer)
	}
	equal(t, "POS-07/S74 once", s.rows(t, keptWhys), Cut)
	equal(t, "POS-07/S74 what was before it", s.rows(t, "select convert_from(body, 'UTF8') from sale.sale_sent"), whole)
	equal(t, "POS-07/S74 whether who closes it was in what was cut off", s.closes(t, 3, s.page(t, of(3), nil).Entries[0].Ref, "เหตุผลสมมติ"), "สมมติ สาม unknown")
	s.send(t, 1, "x", "2", whole+`"prescription":`+inPaper)
	equal(t, "POS-07/S74 no event", s.rows(t, keptWhys), Cut+" "+Cut)
	equal(t, "POS-07/S74 without a prescription", s.send(t, 1, event(3), "3", whole+`"lines":[]}`), keptAnswer)
	equal(t, "POS-07/S74 and why", s.rows(t, keptWhys), Cut+" "+Cut+" "+Unreadable)
	equal(t, "POS-07/S74 all of it is there", s.rows(t, "select convert_from(body, 'UTF8') from sale.sale_sent order by id desc limit 1"), whole+`"lines":[]}`)
	equal(t, "POS-07/S74 no bill", s.rows(t, "select count(*)::text from sale.sale"), "0")
	s.tellsNobody(t, "POS-07/S74")
}

func TestPrescriptionWrittenInAnotherWay(t *testing.T) {
	its := `"` + ofPatient + `"`
	quoted, _ := json.Marshal(`{"prescription":` + inPaper + `}`)
	for _, one := range []struct{ what, sent, want string }{
		{"blanks around a name", `{"a":{" patientName\n":` + its + `,"salt\u0000":1},"b":1}`, `{"a":{},"b":1}`},
		{"a name is JSON", `{"no":"x",` + string(quoted) + `:1,"b":2}`, `{"no":"x","{\"":1,"b":2}`},
		{"what is left of a name is not another", `{"no":"x","no\"salt\":1":"y"}`, `{"no":"x","no\"":"y"}`},
		{"quotes as numbers", `{"a":"{\\u0022patientName\\u0022:\\u0022` + ofPatient + `"}`, `{"a":"{"}`},
		{"a new line before the colon", `{"a":"{\\\"patientName\\\"\\n\\t: ` + ofPatient + `"}`, `{"a":"{\\"}`},
		{"blanks, and no end", `{"a":1,"patientName "` + "\n: " + its, `{"a":1,`},
		{"quotes as numbers, and no end", `{"a":"{\u0022patientName\u0022\t: ` + ofPatient, `{"a":"{`},
	} {
		bill, p := takePrescription([]byte(one.sent))
		equal(t, "POS-07/S75 "+one.what, string(bill), one.want)
		if p == nil || !reflect.DeepEqual(*p, prescription{}) {
			t.Errorf("POS-07/S75 %s: %+v, want one that could not be read", one.what, p)
		}
	}
	for _, blank := range []string{"\u007f", "\u0080", "\u0085", "\u009f", "\u00a0", "\u200b", "\ufeff"} {
		asNumber := fmt.Sprintf(`\u%04x`, []rune(blank)[0])
		for _, name := range []string{blank + "patientName", "patientName" + blank, asNumber + "patientName", "patientName" + asNumber} {
			inText, _ := json.Marshal(`{"` + name + `":` + its + `}`)
			for sent, want := range map[string]string{`{"a":{"` + name + `":` + its + `}}`: `{"a":{}}`, `{"a":` + string(inText) + `}`: `{"a":"{"}`, `{"a":1,"` + name + `":` + its: `{"a":1,`} {
				if bill, p := takePrescription([]byte(sent)); string(bill) != want || p == nil {
					t.Errorf("POS-07/S75 %q becomes %q, %+v", sent, bill, p)
				}
			}
		}
		same := `{"` + blank + `a":"` + asNumber + `salt` + blank + `: 5 g"}`
		bill, p := takePrescription([]byte(same))
		equal(t, "POS-07/S75 nothing of a prescription", fmt.Sprintf("%s%v", bill, p == nil), same+"true")
	}
	if bill, p := takePrescription([]byte(`{"a":1,"prescription ":` + inPaper + `}`)); string(bill) != `{"a":1}` || p == nil || len(p.Lines) != 2 {
		t.Errorf("POS-07/S75 a blank after its own name: %s, %+v", bill, p)
	}
	for _, same := range []string{`{" a ":1, "no\n":"x\u0022salt\u0022", "b":"\\u0022salt\\u0022\\n" }`, `{"a":"\u0022 salt \u0022"`} {
		if bill, p := takePrescription([]byte(same)); string(bill) != same || p != nil {
			t.Errorf("POS-07/S75 %s becomes %s, %+v", same, bill, p)
		}
	}
}

func TestPrescriptionsOfTwoDevices(t *testing.T) {
	dbtest.Alone(t, "it reads the log")
	s := setup(t)
	s.run(t, ofSpecial+has("ING-90004"))
	floods := func(device int) {
		for n := range mostPrescriptions + 2 {
			p := madeUp(1, 2)
			p.No = new(fmt.Sprint(paperNo, device, n))
			said := body(p)
			if n == 0 {
				said = `"x"`
			}
			s.send(t, int64(device), event(1), "1", `{"prescription":`+said+`}`)
		}
	}
	floods(2)
	p := madeUp(1, 2)
	equal(t, "POS-07/S76 another device left no place for it", s.finds(t, SoldWith{}, 1, p.in(special(1, 4), 1), body(p)), "")
	equal(t, "POS-07/S77 and it came later", s.rows(t, "select concat_ws(' ', is_readable, is_late) from sale.sale_prescription where device_id = 1"), "t t")
	dir := t.TempDir()
	done := log.Open(dir)
	floods(1)
	done()
	var written string
	files := os.DirFS(dir)
	names, err := fs.Glob(files, "*")
	for _, name := range names {
		text, wrong := fs.ReadFile(files, name)
		written, err = written+string(text), errors.Join(err, wrong)
	}
	if err != nil || !strings.Contains(written, "a prescription was not kept") || strings.Contains(written, "สมมติ") || strings.Contains(written, paperNo) || strings.Contains(written, saltA) {
		t.Error("POS-07/S76 the log has ", written, err)
	}
	equal(t, "POS-07/S76 of each device: what could be read, and what not, and too many apart", s.rows(t, `select concat_ws(' ', device_id, count(*) filter (where is_readable), count(*) filter (where not is_readable))
		from sale.sale_prescription group by device_id order by device_id`), "1 9 2, 2 9 2")
}

func TestPrescriptionAfterAnotherWhileTheBillWaits(t *testing.T) {
	s := setup(t)
	numbered := func(n int) string { return strings.Replace(inPaper, paperNo, fmt.Sprint(paperNo, n), 1) }
	late := func(event string) string {
		return s.rows(t, "select concat_ws(' ', right(prescription_no, 1), is_late) from sale.sale_prescription where bill_event_id = '"+event+"' order by id")
	}
	for _, n := range []int{1, 2, 1} {
		s.send(t, 1, event(1), "1", `{"prescription":`+numbered(n)+`}`)
	}
	equal(t, "POS-07/S77 the bill waits", late(event(1)), "1 f, 2 t")
	for range 2 {
		s.send(t, 1, event(1), "1", beside(body(bill(1, pieces(1, 1))), `"prescription":`+numbered(3)))
	}
	s.send(t, 1, event(1), "1", beside(body(bill(1, pieces(1, 1))), `"prescription":`+numbered(1)))
	equal(t, "POS-07/S77 with the bill, and the first again", late(event(1)), "1 f, 2 t, 3 t")
	s.send(t, 1, event(2), "2", `{"prescription":"x"}`)
	s.send(t, 1, event(2), "2", `{"prescription":`+numbered(1)+`}`)
	equal(t, "POS-07/S77 after one that could not be read", late(event(2)), "f, 1 f")
}

func TestPrescriptionWithBrokenBytesOrNoSalt(t *testing.T) {
	s := setup(t)
	s.run(t, ofSpecial+has("ING-90004"))
	const other = "0:prescription_other 1:drug_rules_unchecked 2:drug_rules_unchecked"
	p := madeUp(1, 2)
	equal(t, "POS-07/S78 broken bytes", s.finds(t, SoldWith{}, 1, p.in(special(1, 4), 1), strings.Replace(body(p), ofPatient, ofPatient+"\xff", 1)), other)
	equal(t, "POS-07/S78 nothing of it", s.rows(t, paperRows), "1|x")
	equal(t, "POS-07/S78 no salt", s.finds(t, SoldWith{}, 2, p.in(special(2, 4), 2), strings.Replace(body(p), `"`+saltA+`"`, "null", 1)), other)
	equal(t, "POS-07/S78 and it is there", s.rows(t, "select concat_ws(' ', patient_name, coalesce(seal_salt, '-')) from sale.sale_prescription where is_readable"), ofPatient+" -")
}

func TestPrescriptionOfNoEvent(t *testing.T) {
	s := setup(t)
	equal(t, "POS-07/S79 the answer", s.send(t, 1, "x", "1", beside(body(bill(1, pieces(1, 1))), `"prescription":`+inPaper)), keptAnswer)
	equal(t, "POS-07/S79 the bill waits", s.rows(t, keptWhys), EventWrong)
	equal(t, "POS-07/S79 no prescription", s.rows(t, "select count(*)::text from sale.sale_prescription"), "0")
	s.tellsNobody(t, "POS-07/S79")
}
