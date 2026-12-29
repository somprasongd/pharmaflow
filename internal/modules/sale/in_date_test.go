package sale

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
)

// inHand is that by said of these lines that what was in hand had not expired.
func inHand(by int64, lines ...int) func(*Bill) {
	return func(b *Bill) { b.InDate = &InDate{&by, lines} }
}

func TestGoodsThatSomebodySaidHadNotExpired(t *testing.T) {
	s := setup(t)
	s.run(t, more)
	two := func(change ...func(*Bill)) Bill {
		b := with(sold(soaps(1, 1000), soaps(1, 1000)), func(b *Bill) { gave(b, 3, 3) })
		for _, one := range change {
			one(&b)
		}
		return b
	}
	for i, one := range []struct {
		what string
		bill Bill
		want string
	}{
		{"BIL-01/S239 a bill that does not say it", two(), ""},
		{"BIL-01/S236 one line of two", two(inHand(3, 2)), "in_date:2:3:? "},
		{"BIL-01/S236 both", two(inHand(3, 1, 2)), "in_date:1:3:? in_date:2:3:? "},
		{"BIL-01/S236 with too much off", with(sold(set(soaps(1, 1000), 850)), func(b *Bill) { gave(b, 3, 3); inHand(3, 1)(b) }), "owner:1:3:150 in_date:1:3:? "},
		{"BIL-01/S236 nobody knows when", two(inHand(3, 1), func(b *Bill) { b.SoldAt = "x" }), "0:sold_at_wrong in_date:1:3:? "},
		{"BIL-01/S237 somebody else, as the seller says", two(inHand(4, 1)), "in_date:1:4:? "},
		{"BIL-01/S237 a number that nobody has", two(inHand(99, 1)), "in_date:1:99:? "},
		{"BIL-01/S238 a line that the bill has not", two(inHand(3, 1, 3)), "0:in_date_unreadable "},
	} {
		equal(t, one.what, s.reasons(t, byte(i+1), one.bill), one.want)
	}
	parties, isAll := partiesIn([]byte(body(two(inHand(4, 1)))))
	equal(t, "BIL-01/S237 a party", fmt.Sprint(parties, isAll), "[3 4] true")

	text, err := os.ReadFile("../../../test/cases/sent-bill.json")
	var file struct{ InDate json.RawMessage }
	if err := errors.Join(err, json.Unmarshal(text, &file)); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-01/S236 the example can be read", body(readInDate([]json.RawMessage{file.InDate}, 1)), `{"by":1,"lines":[1]}`)
}

// SECRET stands for what somebody answered.
func TestWhatABillSaysOfGoodsInDateThatCannotBeRead(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 100, new("2099-12-31"), nil)
	const right = `"inDate":{"by":3,"lines":[1]},`
	all := []struct{ what, said, want string }{
		{"BIL-01/S239 an older device", "", "|"},
		{"BIL-01/S236 right", right, "|1:3"},
		{"BIL-01/S236 in capitals", strings.Replace(right, "inDate", "INDATE", 1), "|1:3"},
		{"nothing", `"inDate":null,`, ""},
		{"no object", `"inDate":"SECRET",`, ""},
		{"a list", `"inDate":[1],`, ""},
		{"no field", `"inDate":{},`, ""},
		{"another field", `"inDate":{"by":3,"lines":[1],"why":"SECRET"},`, ""},
		{"a field twice", `"inDate":{"by":"SECRET","by":3,"lines":[1]},`, ""},
		{"it is there twice", `"inDate":"SECRET",` + right, ""},
		{"nobody", `"inDate":{"by":null,"lines":[1]},`, ""},
		{"no who", `"inDate":{"lines":[1]},`, ""},
		{"a name", `"inDate":{"by":"SECRET","lines":[1]},`, ""},
		{"below any number", `"inDate":{"by":-1112223334,"lines":[1]},`, ""},
		{"no lines", `"inDate":{"by":3},`, ""},
		{"an empty list", `"inDate":{"by":3,"lines":[]},`, ""},
		{"a line twice", `"inDate":{"by":3,"lines":[1,1]},`, ""},
		{"half a line", `"inDate":{"by":3,"lines":[1.5]},`, ""},
		{"line 0", `"inDate":{"by":3,"lines":[0]},`, ""},
		{"a line that is a text", `"inDate":{"by":3,"lines":["SECRET"]},`, ""},
		{"a line that no bill has", `"inDate":{"by":3,"lines":[1112223334]},`, ""},
		{"a line that this bill has not", `"inDate":{"by":3,"lines":[2]},`, ""},
	}
	for i, c := range all {
		if c.want == "" {
			c.what, c.want = "BIL-01/S238 "+c.what, InDateUnreadable+"|"
		}
		n, first := i+1, ""
		text := strings.Replace(body(bill(n, soaps(1, 1000))), "{", "{"+c.said, 1)
		for _, result := range []string{"recorded", "same"} {
			got := s.send(t, 1, event(n), fmt.Sprint(n), text)
			if !strings.HasPrefix(got, `{"result":"`+result) || first != "" && strings.Replace(got, "same", "recorded", 1) != first {
				t.Errorf("BIL-01/S238 BIL-01/S239 %s: %s after %s", c.what, got, first)
			}
			first = got
			equal(t, c.what, s.rows(t, "select concat((select string_agg(why, ' ') from sale.sale_check where sale_id = s.id and why ~ 'in_date|unknown'), '|', (select string_agg(l.position || ':' || r.staff_id, ' ') from sale.sale_review r join sale.sale_line l on l.id = r.line_id where r.sale_id = s.id)) from sale.sale s where event_id = '"+event(n)+"'"), c.want)
		}
	}
	equal(t, "BIL-01/S238 the goods left each time", s.rows(t, "select sum(qty_base) from sale.sale_line_lot"), fmt.Sprint(len(all)))
	if got := s.rows(t, "select content::text from sale.sale union all select content::text from sale.sale_other union all select convert_from(body, 'UTF8') from sale.sale_sent where body is not null"); strings.Contains(got, "SECRET") || strings.Contains(got, "1112223334") || !strings.Contains(got, `"inDate"`) {
		t.Errorf("BIL-01/S238 it is kept: %s", got)
	}
	equal(t, "BIL-01/S238 nor whom it named, who is no party to the bill", s.rows(t, "select string_agg(distinct concat(parties, ' ', has_all_parties, ' ', content->'inDate'), '; ') from sale.sale s where exists (select from sale.sale_check where sale_id = s.id and why = '"+InDateUnreadable+"')"), `{1} f {"by":null,"lines":null}`)
	other := strings.Replace(body(bill(2, soaps(1, 1000))), "{", `{"inDate":{"by":4,"lines":[1]},`, 1)
	if got := s.send(t, 1, event(2), "2", other); !strings.HasPrefix(got, `{"result":"other"`) {
		t.Errorf("BIL-01/S239 somebody else said it: %s", got)
	}
	equal(t, "BIL-01/S239 the list stays", s.rows(t, "select string_agg(staff_id::text, ' ') from sale.sale_review where topic = 'in_date' and sale_id = (select id from sale.sale where event_id = '"+event(2)+"')"), "3")
}

func TestTheOwnerSeesWhoSaidThatGoodsHadNotExpired(t *testing.T) {
	s := setup(t)
	now := time.Date(2026, 12, 28, 23, 0, 0, 0, thai)
	const day = "2026-12-28 09:00+07"
	s.run(t, "alter table sale.sale_review disable trigger keep; alter table sale.sale_line disable trigger keep; "+listing(1, day, day, 3, "in_date", "(3, null::bigint), (3, null)")+listing(1, day, day, 3, "in_date", "(3, null::bigint)")+listing(1, day, day, 4, "in_date", "(3, null::bigint)")+
		listing(1, day, day, 3, "discount", "(3, 5)")+listing(2, day, day, 2, "in_date", "(2, null::bigint)"))
	noCosts := manager
	noCosts.seesCosts = false
	own := noCosts
	own.Staff, own.onlyOwn = 4, true
	for _, one := range []struct {
		what  string
		who   viewer
		topic *saleapi.OwnerListTopic
		want  string
	}{
		{"BIL-01/S240 all of it, without the right to see costs", noCosts, nil, "discount:5 in_date:null in_date:null in_date:null in_date:null |discount:3:1:false:5:false in_date:3:2:false:null:false in_date:3:1:true:null:false "},
		{"BIL-01/S240 only this", manager, new(saleapi.InDate), "in_date:null in_date:null in_date:null in_date:null |discount:3:1:false:5:false in_date:3:2:false:null:false in_date:3:1:true:null:false "},
		{"BIL-01/S240 only of their own bills", own, nil, "in_date:null |in_date:3:1:true:null:false "},
		{"BIL-01/S240 another shop", viewer{Actor: branch}, nil, "in_date:null |in_date:2:1:false:null:false "},
	} {
		page, got := s.forOwner(t, one.who, now, saleapi.ListForOwnerParams{Topic: one.topic}), ""
		for _, its := range page.Items {
			got += fmt.Sprint(its.Topic, ":", body(its.AmountSatang), " ")
		}
		got += "|"
		for _, its := range page.People {
			got += fmt.Sprint(its.Topic, ":", *its.StaffId, ":", its.BillCount, ":", its.IsUnproven, ":", body(its.AmountSatang), ":", its.IsAmountPartial, " ")
		}
		equal(t, one.what, got, one.want)
	}
}
