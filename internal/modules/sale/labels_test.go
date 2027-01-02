package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/label"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

const (
	whoLooked = "select concat_ws(' ', shop_id, staff_id, device_id, entity, entity_id, change, before::text, after::text) from platform.audit_log where action = 'label.person_seen' order by id"
	itsNumber = "select id::text from sale.sale where shop_id = %d and event_id::text like '%%%d'"
)

func (s shop) labelsOf(t *testing.T, who viewer, bill int64) (out saleapi.BillLabels, err error) {
	t.Helper()
	err = dbtest.Within(t, "the labels", func(ctx context.Context) (err error) {
		out, err = s.labels(ctx, who, bill)
		return err
	})
	return out, err
}

// numbered is the bill of a shop whose event ends so.
func (s shop) numbered(t *testing.T, shop, event int) (id int64) {
	t.Helper()
	if _, err := fmt.Sscan(s.rows(t, fmt.Sprintf(itsNumber, shop, event)), &id); err != nil {
		t.Fatal(err)
	}
	return id
}

// brief is each print as its day, what is doubted, before the sale or not, and the line, copies and reprint of each label.
func brief(of saleapi.BillLabels) string {
	all := []string{fmt.Sprint(of.IsVoid, of.ReturnedLines)}
	for _, p := range of.Prints {
		one := "-"
		if p.PrintedAt != nil {
			one = p.PrintedAt.UTC().Format("0102")
		}
		one += fmt.Sprint(p.Checks, p.IsBeforeSale)
		for _, l := range p.Labels {
			line := "-"
			if l.Line != nil {
				line = fmt.Sprint(*l.Line)
			}
			one += fmt.Sprintf(" %s:%d:%t", line, l.Copies, l.IsReprint)
		}
		all = append(all, one)
	}
	return strings.Join(all, ", ")
}

func TestLabelsOfABill(t *testing.T) {
	s, one := withBill(t), sample(t)
	s.send(t, 1, event(2), "2", body(bill(2, pieces(1, 1), pieces(2, 1))))
	s.send(t, 2, event(3), "3", body(bill(3, pieces(1, 1), pieces(2, 1))))
	day := func(text, day string) string { return but(t, text, `"2026-08-01`, `"2026-`+day) }
	cart := but(t, day(one, "07-01"), `"isBeforeSale":false`, `"isBeforeSale":true`, `"line":1`, `"line":null`, `{"name":"สมมติ ผู้รับยา","years":5,"months":6}`, "null")
	equal(t, "LBL-04/S15", s.prints(t, till, "", day(one, "09-01"), asPrint(t, day(one, "08-15"), 502, 2), asPrint(t, cart, 503, 1), asPrint(t, but(t, one, `"2026-08-01`, `"2569-08-01`, `"staffId":1`, `"staffId":99`), 504, 1))+" "+s.prints(t, second, "", asPrint(t, day(one, "08-02"), 505, 1)), "ok ok ok ok ok")
	got, err := s.labelsOf(t, manager, 1)
	if err != nil {
		t.Fatal(err)
	}
	const two = " 1:2:false 2:1:true"
	equal(t, "LBL-04/S15 as they were printed, and one without a time as it came", brief(got), "false [], 0701[] true -:2:false 2:1:true, 0802[] false"+two+", 0901[] false"+two+", -[time_wrong staff_not_here] false"+two)
	last := got.Prints[1]
	equal(t, "LBL-04/S15 from another device", fmt.Sprint(last.DeviceId, last.DeviceName != "" && last.DeviceName != got.Prints[2].DeviceName, last.ReceivedAt.IsZero(), *last.StaffId, " ", *last.StaffName), "2 true false 1 "+s.rows(t, "select name from org.staff where id = 1"))
	equal(t, "LBL-04/S15 by nobody whom this shop knows", fmt.Sprint(*got.Prints[3].StaffId, got.Prints[3].StaffName), "99 <nil>")

	// Every text is the one of the file that came, each in its place.
	var said struct {
		ShopName, ShopAddress, ShopPhone, Day, Pharmacist any
		Person                                            any
		Labels                                            []map[string]any
	}
	var read struct{ Prints []json.RawMessage }
	if err := errors.Join(json.Unmarshal([]byte(one), &said), json.Unmarshal([]byte(body(got)), &read)); err != nil {
		t.Fatal(err)
	}
	want := body(said)
	if err := json.Unmarshal(read.Prints[2], &said); err != nil {
		t.Fatal(err)
	}
	equal(t, "LBL-04/S15 each text", body(said), want)

	other, err := s.labelsOf(t, manager, 2)
	equal(t, "LBL-04/S15 of the other bill", fmt.Sprint(brief(other), err), "false [], 0815[] false"+two+"<nil>")
	none, err := s.labelsOf(t, manager, 3)
	equal(t, "LBL-04/S15 of a bill without any", fmt.Sprint(body(none), err), `{"isVoid":false,"prints":[],"returnedLines":[]}<nil>`)

	comes := func(key byte, bill int64, what saleapi.BillReturnRequest) string {
		t.Helper()
		if got := s.gives(t, till, bill, key, what); !strings.HasPrefix(got, "RF-") {
			t.Fatal(got)
		}
		got, err := s.labelsOf(t, manager, bill)
		return fmt.Sprint(got.IsVoid, got.ReturnedLines, len(got.Prints), err)
	}
	equal(t, "LBL-04/S16 a part of one line", comes(1, 1, asks(1000, back(2, 2, 1, "sellable"))), "false [2] 4 <nil>")
	equal(t, "LBL-04/S16 and of the other", comes(2, 1, asks(1000, back(1, 1, 1, "sellable"))), "false [1 2] 4 <nil>")
	equal(t, "LBL-04/S16 cancelled", comes(3, 2, voids(asks(2000, back(1, 1, 1, "sellable"), back(2, 2, 1, "sellable")))), "true [1 2] 1 <nil>")
	none, _ = s.labelsOf(t, manager, 3)
	equal(t, "LBL-04/S16 nothing came back", brief(none), "false []")
}

func TestWhoOpensTheLabelsOfABill(t *testing.T) {
	s, one := withBill(t), sample(t)
	const person = `{"name":"สมมติ ผู้รับยา","years":5,"months":6}`
	of := func(n, bill int, who string) string { return asPrint(t, but(t, one, person, who), n, bill) }
	for n := 2; n <= 4; n++ {
		s.send(t, 1, event(n), fmt.Sprint(n), body(bill(n, pieces(1, 1), pieces(2, 1))))
	}
	s.record(t, branch, 9, bill(1, pieces(1, 1), pieces(1, 1))) // shop 2, of another legal entity
	theirs := but(t, one, `"billEventId":"`+event(1)+`"`, `"billEventId":"09000000-0000-0000-0000-000000000000"`)
	equal(t, "LBL-04/S17", s.prints(t, till, "", one, of(502, 2, `{"name":null,"years":null,"months":0}`), of(503, 3, "null"))+" "+s.prints(t, branch, "", theirs), "ok ok ok ok")
	theirBill := s.numbered(t, 2, 0)
	there := viewer{Actor: branch, seesPeople: true}
	onlyOwn := manager
	onlyOwn.onlyOwn, onlyOwn.Staff = true, 3
	for what, ask := range map[string]struct {
		who  viewer
		bill int64
	}{"no such bill": {manager, 999}, "of another shop": {manager, theirBill}, "from that shop": {there, 2}, "of somebody else": {onlyOwn, 1}} {
		if got, err := s.labelsOf(t, ask.who, ask.bill); !errors.Is(err, errNoBill) || len(got.Prints) > 0 {
			t.Errorf("LBL-04/S17 %s: %v, %v", what, body(got), err)
		}
	}
	equal(t, "LBL-04/S18 nobody saw a name yet", s.rows(t, whoLooked), "")
	got, err := s.labelsOf(t, there, theirBill)
	equal(t, "LBL-04/S17 their own", fmt.Sprint(len(got.Prints), err), "1 <nil>")

	seen := func(bill int64) string {
		t.Helper()
		got, err := s.labelsOf(t, manager, bill)
		if err != nil || len(got.Prints) != 1 {
			t.Fatal(got, err)
		}
		return fmt.Sprint(body(got.Prints[0].Person), got.Prints[0].IsPersonRemoved)
	}
	equal(t, "LBL-04/S18 a name", seen(1)+seen(1), strings.Repeat(`{"months":6,"name":"สมมติ ผู้รับยา","years":5}false`, 2))
	equal(t, "LBL-04/S18 only an age", seen(2), `{"months":0,"name":null,"years":null}false`)
	equal(t, "LBL-04/S18 nobody was entered", seen(3), "nullfalse")
	want := fmt.Sprintf("2 2 3 sale.sale %d event, 1 1 1 sale.sale 1 event, 1 1 1 sale.sale 1 event, 1 1 1 sale.sale 2 event", theirBill)
	equal(t, "LBL-04/S18 who looked, each time", s.rows(t, whoLooked), want)
	equal(t, "LBL-04/S18 without a name or a text", s.rows(t, "select count(*)::text from platform.audit_log a where a::text like '%สมมติ%'"), "0")
	if Sentences[personSeen] == "" {
		t.Error("LBL-04/S18 no words for the trace")
	}

	s.run(t, "create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on platform.audit_log for each row execute function public.fail()")
	if got, err := s.labelsOf(t, manager, 1); err == nil || len(got.Prints) > 0 {
		t.Errorf("LBL-04/S18 a name without a trace: %s", body(got))
	}
	s.run(t, "drop trigger fail on platform.audit_log")
	s.run(t, "select set_config('pf.shop_id', '1', true), set_config('pf.staff_id', '1', true), set_config('pf.action', 'made.up', true); delete from sale.label_print_person where id = 1")
	equal(t, "LBL-04/S18 removed", seen(1), "nulltrue")
	equal(t, "LBL-04/S18 no name, no entry", s.rows(t, whoLooked), want)
}

func TestLabelsOfABillThatNobodyCouldRead(t *testing.T) {
	s, one := withBill(t), sample(t)
	n := 600
	whys := func(scenario string, bill int, want string) {
		t.Helper()
		n++
		equal(t, scenario, s.prints(t, till, "", asPrint(t, one, n, bill)), "ok")
		equal(t, scenario+", and why", s.rows(t, onlyChecks), "1:"+want)
	}
	s.send(t, 1, event(4), "4", `{"no":`)
	whys("LBL-04/S19 it came once", 4, "")
	s.send(t, 1, event(4), "4", `{"no":`)
	s.send(t, 1, event(4), "5", `{"no":`)
	equal(t, "LBL-04/S19 two arrivals", s.rows(t, "select count(*)::text from sale.sale_sent where event_id::text like '%4'"), "2")
	whys("LBL-04/S19 the same came again", 4, "")
	s.send(t, 1, event(4), "6", `{"other":`)
	whys("LBL-04/S19 something else came too", 4, BillOther)
	whys("LBL-04/S19 of a bill that could be read", 1, "")
	s.send(t, 1, event(1), "1", body(bill(1, pieces(1, 1))))
	whys("LBL-04/S19 of one that came as something else", 1, BillOther)
}

func TestLabelsOfABillThatFailedFirst(t *testing.T) {
	s, one := withBill(t), sample(t)
	n := 600
	seen := func(bill int) (out string) {
		t.Helper()
		got, err := s.labelsOf(t, manager, s.numbered(t, 1, bill))
		for _, p := range got.Prints {
			out += fmt.Sprint(p.Checks)
		}
		return out + fmt.Sprint(err)
	}
	prints := func(scenario string, bill int, want string) {
		t.Helper()
		n++
		equal(t, scenario, s.prints(t, till, "", asPrint(t, one, n, bill)), "ok")
		equal(t, scenario+", and why", s.rows(t, onlyChecks), "1:"+want)
	}
	texts := map[int]string{}
	for i := 4; i <= 7; i++ {
		texts[i] = body(bill(i, pieces(1, 1), pieces(2, 1)))
	}
	plain := texts[7]
	texts[5], texts[7] = strings.Replace(texts[5], "{", `{"coupon":1,`, 1), strings.Replace(plain, "{", `{"coupon":1,`, 1)
	s.run(t, "create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on sale.sale_payment for each row execute function public.fail()")
	for i := 4; i <= 7; i++ {
		equal(t, "LBL-04/S20 it fails", s.send(t, 1, event(i), fmt.Sprint(i), texts[i]), keptAnswer)
	}
	s.run(t, "drop trigger fail on sale.sale_payment")
	texts[6], texts[7] = body(bill(6, pieces(1, 2), pieces(2, 1))), plain
	for i := 4; i <= 7; i++ {
		if got := s.send(t, 1, event(i), fmt.Sprint(i), texts[i]); !strings.HasPrefix(got, `{"result":"recorded"`) {
			t.Fatal(got)
		}
	}
	prints("LBL-04/S20 the same bill", 4, "")
	prints("LBL-04/S20 with a field that nobody knows", 5, "")
	prints("LBL-04/S20 another bill", 6, BillOther)
	prints("LBL-04/S20 other only in a field that nobody knows", 7, BillOther)
	equal(t, "LBL-04/S20 when they are opened", seen(4)+seen(5)+seen(6), "[]<nil>[]<nil>[bill_other]<nil>")

	s.send(t, 1, event(4), "4", body(bill(4, pieces(1, 3))))
	s.send(t, 1, event(5), "5", strings.Replace(texts[5], `"coupon":1`, `"coupon":2`, 1))
	equal(t, "LBL-04/S21", seen(4)+seen(5)+seen(6), "[bill_other]<nil>[bill_other]<nil>[bill_other]<nil>")
	prints("LBL-04/S21 and one that comes later", 4, BillOther)
	equal(t, "LBL-04/S21 said once", seen(4), "[bill_other][bill_other]<nil>")
}

// A server from before a bill said whom it is for put all of it aside for people, and took it as a bill without that when it came again.
func TestLabelsOfABillFromBeforeAnUpdate(t *testing.T) {
	s, one := withBill(t), sample(t)
	said := `"customer":"` + patient + `","buyerCustomer":"` + buyer + `",`
	for i, is := range []struct{ what, from, to, why string }{
		{"the same bill", "", "", ""}, {"of another total", `"total":`, `"total":1`, BillOther}, {"for somebody else", patient, buyer, BillOther}, {"for nobody", said, "", BillOther},
	} {
		n := 4 + i
		text := saying(bill(n, pieces(1, 1), pieces(2, 1)), said)
		s.run(t, fmt.Sprintf("insert into sale.sale_sent (shop_id, device_id, device_seq, event_id, why, body) values (1, 1, %d, '%s', 'failed', convert_to('%s', 'UTF8'))", n, event(n), strings.Replace(text, is.from, is.to, 1)))
		if got := s.send(t, 1, event(n), fmt.Sprint(n), strings.Replace(text, said, "", 1)); !strings.HasPrefix(got, `{"result":"recorded"`) {
			t.Fatal(got)
		}
		s.run(t, fmt.Sprintf("alter table sale.sale_sent disable trigger keep; update sale.sale_sent set why = 'unknown_fields', body = convert_to('%s', 'UTF8') where event_id = '%s' and why is null; alter table sale.sale_sent enable trigger keep", text, event(n)))
		equal(t, "LBL-04/S62 both are there, "+is.what, s.rows(t, "select string_agg(why, ' ' order by id) from sale.sale_sent where event_id = '"+event(n)+"'"), "failed unknown_fields")
		equal(t, "LBL-04/S62 "+is.what, s.prints(t, till, "", asPrint(t, one, 700+n, n))+" "+s.rows(t, onlyChecks), "ok 1:"+is.why)
		got, err := s.labelsOf(t, manager, s.numbered(t, 1, n))
		equal(t, "LBL-04/S62 when they are opened, "+is.what, fmt.Sprint(got.Prints[0].Checks, err), "["+is.why+"] <nil>")
	}
}

func TestWhoSeesForWhomALabelWas(t *testing.T) {
	s, one := withBill(t), sample(t)
	const person = `{"name":"สมมติ ผู้รับยา","years":5,"months":6}`
	equal(t, "LBL-04/S22", s.prints(t, till, "", one, asPrint(t, but(t, one, person, "null", `"2026-08-01`, `"2026-08-02`), 502, 1)), "ok ok")
	seen := func(who viewer) string {
		t.Helper()
		got, err := s.labelsOf(t, who, 1)
		if err != nil || len(got.Prints) != 2 || brief(got) != "false [], 0801[] false 1:2:false 2:1:true, 0802[] false 1:2:false 2:1:true" {
			t.Fatal(brief(got), err)
		}
		out := ""
		for _, p := range got.Prints {
			out += fmt.Sprint(body(p.Person), p.IsPersonHidden, p.IsPersonRemoved, " ")
		}
		return out
	}
	other := manager
	other.seesPeople = false
	equal(t, "LBL-04/S22 who may not", seen(other), "nulltrue false nullfalse false ")
	equal(t, "LBL-04/S22 no trace of a name that nobody saw", s.rows(t, whoLooked), "")
	equal(t, "LBL-04/S22 who may", seen(manager), `{"months":6,"name":"สมมติ ผู้รับยา","years":5}false false nullfalse false `)
	equal(t, "LBL-04/S22 and the trace", s.rows(t, whoLooked), "1 1 1 sale.sale 1 event")
	s.run(t, "select set_config('pf.shop_id', '1', true), set_config('pf.staff_id', '1', true), set_config('pf.action', 'made.up', true); delete from sale.label_print_person where id = 1")
	equal(t, "LBL-04/S22 removed for all of them", seen(other)+seen(manager), strings.Repeat("nullfalse true nullfalse false ", 2))
}

func TestPrintedNextToNow(t *testing.T) {
	inUse := map[int64]label.InUse{
		1: {Texts: map[string]map[string]string{"L1": {"dose": "หนึ่ง", "warning": "สอง"}, "L2": {}}},
		2: {Texts: map[string]map[string]string{"L1": {}, "L2": {}}, Chosen: []label.Chosen{{Code: "L2", For: "any"}}},
		4: {Texts: map[string]map[string]string{"L1": {}, "L2": {}}, Chosen: []label.Chosen{{Code: "L2", For: "any"}}, IsToChooseAgain: true},
		5: {Texts: map[string]map[string]string{"L1": {}, "L2": {}}, Chosen: []label.Chosen{{Code: "L2", For: "child"}}},
	}
	of := func(product int64, code string, dose, warning *string, edited ...string) saledb.PrintedLabelsOfRow {
		return saledb.PrintedLabelsOfRow{ProductID: &product, LabelCode: &code, Dose: dose, Warning: warning, Edited: edited}
	}
	alone, stray := of(1, "L1", new("หนึ่ง"), new("สอง")), of(1, "L1", new("หนึ่ง"), new("สอง"))
	alone.LabelCode, stray.ProductID = nil, nil
	for what, c := range map[string]struct {
		its  saledb.PrintedLabelsOfRow
		want saleapi.LabelNow
	}{
		"the same":               {of(1, "L1", new("หนึ่ง"), new("สอง")), saleapi.LabelSame},
		"another word":           {of(1, "L1", new("หนึ่งครึ่ง"), new("สอง")), saleapi.LabelReworded},
		"it has more now":        {of(1, "L1", new("หนึ่ง"), nil), saleapi.LabelReworded},
		"it has less now":        {of(1, "L2", new("หนึ่ง"), nil), saleapi.LabelReworded},
		"somebody wrote over it": {of(1, "L1", new("หนึ่งครึ่ง"), new("สอง"), "dose"), saleapi.LabelSame},
		"over another field":     {of(1, "L1", new("หนึ่งครึ่ง"), new("สอง"), "warning"), saleapi.LabelReworded},
		"left out":               {of(1, "L1", nil, new("สอง"), "dose"), saleapi.LabelSame},
		"no label of it now":     {of(1, "L9", nil, nil), saleapi.LabelGone},
		"another one was chosen": {of(2, "L1", nil, nil), saleapi.LabelNotChosen},
		"the chosen one":         {of(2, "L2", nil, nil), saleapi.LabelSame},
		"to choose again":        {of(4, "L1", nil, nil), saleapi.LabelToChoose},
		"again, and gone":        {of(4, "L9", nil, nil), saleapi.LabelGone},
		"another for a child":    {of(5, "L1", nil, nil), saleapi.LabelSame},
		"not sold now":           {of(3, "L1", nil, nil), saleapi.LabelNowUnknown},
		"somebody wrote all":     {alone, saleapi.LabelNowUnknown},
		"of no line of the bill": {stray, saleapi.LabelNowUnknown},
	} {
		if got := nowOf(saleapi.LabelPrint{}, c.its, inUse); got != c.want {
			t.Errorf("LBL-04/S36 %s: %s, want %s", what, got, c.want)
		}
	}
	for months, want := range map[int32]saleapi.LabelNow{30: saleapi.LabelNotChosen, 300: saleapi.LabelSame} {
		if got := nowOf(saleapi.LabelPrint{Person: &saleapi.LabelPerson{Months: &months}}, of(5, "L1", nil, nil), inUse); got != want {
			t.Errorf("LBL-04/S36 of %d months, when one for children was chosen: %s, want %s", months, got, want)
		}
	}

	s, one := withBill(t), sample(t)
	now := func() (out string) {
		t.Helper()
		got, err := s.labelsOf(t, manager, 1)
		for _, p := range got.Prints {
			out += fmt.Sprint(p.BillEventId == event(1), p.Now)
		}
		return out + fmt.Sprint(err)
	}
	equal(t, "LBL-04/S36", s.prints(t, till, "", one), "ok")
	equal(t, "LBL-04/S34 LBL-04/S36 read for each label", now(), "true [gone unknown]<nil>")
	s.send(t, 1, event(1), "1", body(bill(1, pieces(1, 1))))
	equal(t, "LBL-04/S36 a line may be of another content", now(), "true [unknown unknown]<nil>")
}

func TestLabelsFromTheQueue(t *testing.T) {
	s, one := withBill(t), sample(t)
	s.send(t, 1, event(4), "4", `{"no":`)
	equal(t, "LBL-04/S37", s.prints(t, till, "", asPrint(t, one, 604, 4)), "ok")
	ref := ""
	for _, e := range s.page(t, manager, nil).Entries {
		if e.BillId == nil {
			ref = e.Ref
		}
	}
	ask := func(who viewer, ref string) (out saleapi.BillLabels, err error) {
		t.Helper()
		err = dbtest.Within(t, "the labels of an entry", func(ctx context.Context) (err error) {
			out, err = s.keptLabels(ctx, who, ref)
			return err
		})
		return out, err
	}
	seen := func(who viewer) string {
		t.Helper()
		got, err := ask(who, ref)
		if err != nil || len(got.Prints) != 1 || len(got.Prints[0].Labels) != 2 {
			t.Fatal(body(got), err)
		}
		return fmt.Sprint(body(got.Prints[0].Person), got.Prints[0].IsPersonHidden, got.Prints[0].Checks, got.Prints[0].Now)
	}
	blind, onlyOwn, there := manager, manager, manager
	blind.seesPeople, onlyOwn.onlyOwn, there.Actor = false, true, branch
	equal(t, "LBL-04/S37 the name is hidden", seen(blind), "nulltrue [] [unknown unknown]")
	equal(t, "LBL-04/S37 and nobody saw it", s.rows(t, whoLooked), "")
	equal(t, "LBL-04/S37", seen(manager), `{"months":6,"name":"สมมติ ผู้รับยา","years":5}false [] [unknown unknown]`)
	equal(t, "LBL-04/S37 who looked", s.rows(t, whoLooked), "1 1 1 sale.sale_sent "+s.rows(t, "select id::text from sale.sale_sent where event_id::text like '%4'")+" event")
	s.send(t, 1, event(4), "5", `{"other":`)
	equal(t, "LBL-04/S37 the reason comes with it", seen(blind), "nulltrue [bill_other] [unknown unknown]")
	for what, c := range map[string]struct {
		who viewer
		ref string
	}{"who sees only their own bills": {onlyOwn, ref}, "another shop": {there, ref}, "made up": {manager, "x"}, "nothing there": {manager, event(9) + ".0.1"}, "one that is a bill": {manager, event(1) + ".1.1"}} {
		if got, err := ask(c.who, c.ref); !errors.Is(err, errNoEntry) || len(got.Prints) > 0 {
			t.Errorf("LBL-04/S37 %s: %s, %v", what, body(got), err)
		}
	}
}
