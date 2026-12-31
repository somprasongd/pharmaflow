package sale

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"math"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// pays gives the bill these payments in place of its cash.
func pays(b Bill, rounding int64, all ...Payment) Bill {
	b.Cash, b.Payments, b.Rounding = nil, all, &rounding
	return b
}

// coins is that much in cash, out of 10 baht more.
func coins(satang int64) Payment {
	return Payment{Method: new(inCash), Channel: new("เงินสด"), Amount: &satang, Tendered: new(satang + 1000), Change: new(int64(1000))}
}

func seenBy(who int64, method string, satang int64) Payment {
	return Payment{Method: &method, Channel: new("ช่องทางสมมติ"), Amount: &satang, Reference: new("อ้างอิงสมมติ"), ConfirmedBy: &who}
}

// but is p with something else.
func (p Payment) but(change func(*Payment)) Payment {
	change(&p)
	return p
}

// rounds sets to what a shop rounds cash down, and when it did.
func rounds(shop, step int, since string) string {
	return fmt.Sprintf("insert into org.shop_setting (shop_id, key, value, updated_at) values (%d, 'cash_rounding', '%d', '%s') on conflict (shop_id, key) do update set value = excluded.value, updated_at = excluded.updated_at", shop, step, since)
}

const (
	payments = `select concat_ws(' ', coalesce(p.method, '-'), coalesce(p.channel, '-'), coalesce(p.amount::text, '-'), coalesce(p.reference, '-'), coalesce(p.confirmed_by::text, '-'), coalesce(p.tendered::text, '-'), coalesce(p.change::text, '-'))
		from sale.sale_payment p join sale.sale s on s.id = p.sale_id where s.event_id = '%s' order by p.id`
	whyNot = "select coalesce(string_agg(c.why, ' ' order by c.id), '') from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '%s' and c.line_id is null"
)

func TestManyPayments(t *testing.T) {
	s := setup(t)
	s.run(t, more+";"+crew+";"+rounds(1, 100, "2026-01-01Z"))
	all := func(rounding int64, all ...Payment) Bill { return pays(sold(soaps(2, 1000)), rounding, all...) }
	total := func(satang int64, b Bill) Bill { return with(b, func(b *Bill) { b.Total = &satang }) }
	transfer, long := seenBy(3, "transfer", 1000), strings.Repeat("ก", 101)
	nobody := transfer.but(func(p *Payment) { p.ConfirmedBy = nil })
	ten := slices.Repeat([]Payment{seenBy(3, "card", 200)}, 10)
	const wrong, rounding, other = "0:payment_wrong ", "0:rounding_wrong ", "0:paid_other "
	for i, one := range []struct {
		what string
		bill Bill
		want string
	}{
		{"BIL-01/S72 one in cash", all(0, coins(2000)), ""},
		{"BIL-01/S72 one that is not", all(0, seenBy(3, "promptpay", 2000)), ""},
		{"BIL-01/S72 each way", all(0, coins(400), seenBy(3, "promptpay", 400), seenBy(1, "transfer", 400), seenBy(3, "card", 400), seenBy(1, "other", 400)), ""},
		{"BIL-01/S72 ten", all(0, ten...), ""},
		{"BIL-01/S72 no reference", all(0, coins(1000), transfer.but(func(p *Payment) { p.Reference = nil })), ""},
		{"BIL-01/S72 100 letters", all(0, coins(1000), transfer.but(func(p *Payment) { p.Reference, p.Channel = new(long[3:]), new(long[3:]) })), ""},
		{"BIL-01/S72 nothing to pay", pays(off(sold(soaps(1, 1000)), 1000, 1000), 0, coins(0)), ""},
		{"BIL-01/S73 a satang less", all(0, coins(1000), seenBy(3, "transfer", 999)), other},
		{"BIL-01/S73 a satang more", all(0, coins(1001), transfer), other},
		{"BIL-01/S73 without what was rounded", all(-25, coins(1000), transfer), other},
		{"BIL-01/S73 it does not say that it was rounded", with(all(0, coins(975), transfer), func(b *Bill) { b.Rounding = nil }), other},
		{"BIL-01/S73 no payment", all(0), "0:not_paid "},
		{"BIL-01/S73 not how much of the first", all(0, transfer.but(func(p *Payment) { p.Amount = nil }), coins(1)), "0:not_paid "},
		{"BIL-01/S73 nor of two apart", all(0, transfer.but(func(p *Payment) { p.Amount = nil }), coins(1), coins(1).but(func(p *Payment) { p.Amount = nil })), "0:not_paid "},
		{"BIL-01/S73 too much to count", all(0, seenBy(3, "card", math.MaxInt64), seenBy(3, "card", math.MaxInt64), seenBy(3, "card", 2002)), other},
		{"BIL-01/S74 another way", all(0, coins(1000), seenBy(3, "เงินสด", 1000)), wrong},
		{"BIL-01/S74 no way", all(0, coins(1000), transfer.but(func(p *Payment) { p.Method = nil })), wrong},
		{"BIL-01/S74 no channel", all(0, coins(1000).but(func(p *Payment) { p.Channel = nil }), transfer), wrong},
		{"BIL-01/S74 only spaces, two next to each other", all(0, transfer.but(func(p *Payment) { p.Channel = new(" ") }), coins(1000).but(func(p *Payment) { p.Channel = new("\x00") })), wrong},
		{"BIL-01/S74 a channel that is too long", all(0, coins(1000), transfer.but(func(p *Payment) { p.Channel = &long })), wrong},
		{"BIL-01/S74 a reference that is too long", all(0, coins(1000), transfer.but(func(p *Payment) { p.Reference = &long })), wrong},
		{"BIL-01/S74 less than nothing, two apart", all(0, seenBy(3, "card", -1), coins(2002), seenBy(3, "card", -1)), wrong},
		{"BIL-01/S74 nothing", all(0, coins(2000), seenBy(3, "card", 0)), wrong},
		{"BIL-01/S74 given", all(0, coins(1000), transfer.but(func(p *Payment) { p.Tendered = new(int64(1000)) })), wrong},
		{"BIL-01/S74 change", all(0, coins(1000), transfer.but(func(p *Payment) { p.Change = new(int64(0)) })), wrong},
		{"BIL-01/S74 eleven", all(200, append(ten, coins(200))...), wrong + rounding},
		{"BIL-01/S74 in the old way too", with(all(0, coins(2000)), func(b *Bill) { b.Cash = paid(b.Total) }), wrong},
		{"BIL-01/S34 BIL-01/S72 the change of the last", all(0, transfer, coins(1000).but(func(p *Payment) { p.Change = new(int64(1)) })), "0:change_other "},
		{"BIL-01/S34 BIL-01/S72 nobody knows the change", all(0, coins(1000).but(func(p *Payment) { p.Change = nil }), transfer), "0:change_unknown "},
		{"BIL-01/S75 down", all(-25, coins(900), seenBy(3, "transfer", 1075)), ""},
		{"BIL-01/S75 just under a baht", all(-99, seenBy(3, "transfer", 1001), coins(900)), ""},
		{"BIL-01/S75 a baht", all(-100, coins(900), transfer), rounding},
		{"BIL-01/S75 up", all(1, coins(1001), transfer), rounding},
		{"BIL-01/S75 no cash", all(-25, transfer, seenBy(3, "card", 975)), rounding},
		{"BIL-01/S75 cash of nothing", all(-25, transfer, seenBy(3, "card", 975), coins(0)), rounding},
		{"BIL-01/S75 until nothing is left", total(50, all(-50, coins(0))), rounding + "0:total_other "},
		{"BIL-01/S75 a baht is left", total(150, all(-50, coins(100))), "0:total_other "},
		{"BIL-01/S75 less than can be", all(math.MinInt64, coins(2000)), other + rounding},
		{"BIL-01/S76 nobody", all(0, coins(1000), nobody), "0:confirmer_unknown "},
		{"BIL-01/S76 nobody, and nobody knows when", with(all(0, nobody, nobody), func(b *Bill) { b.SoldAt = "x" }), "0:sold_at_wrong 0:confirmer_unknown "},
		{"BIL-01/S76 no such number, the first", all(0, seenBy(99, "card", 1000), transfer), "0:confirmer_not_here "},
		{"BIL-01/S76 of another shop, the last", all(0, transfer, seenBy(8, "card", 1000)), "0:confirmer_not_here "},
		{"BIL-01/S76 who came later", all(0, coins(1000), seenBy(10, "card", 1000)), "0:confirmer_not_here "},
		{"BIL-01/S76 closed, and changed since", all(0, seenBy(6, "card", 500), coins(1000), seenBy(5, "card", 500)), "0:confirmer_closed 0:confirmer_changed "},
		{"BIL-01/S76 who sold it is told once", with(all(0, seenBy(99, "card", 2000)), func(b *Bill) { b.Seller = new(int64(99)) }), "0:seller_not_here "},
	} {
		equal(t, one.what, s.reasons(t, byte(i+1), one.bill), one.want)
	}
	of := func(no byte) string {
		return fmt.Sprintf(payments, fmt.Sprintf("%02x000000-0000-0000-0000-000000000000", no))
	}
	equal(t, "BIL-01/S72 in their order", s.rows(t, of(3)), "cash เงินสด 400 - - 1400 1000, promptpay ช่องทางสมมติ 400 อ้างอิงสมมติ 3 - -, transfer ช่องทางสมมติ 400 อ้างอิงสมมติ 1 - -, card ช่องทางสมมติ 400 อ้างอิงสมมติ 3 - -, other ช่องทางสมมติ 400 อ้างอิงสมมติ 1 - -")
	equal(t, "BIL-01/S74 what cannot be right", s.rows(t, of(16))+", "+s.rows(t, of(20))+", "+s.rows(t, of(21)), "cash เงินสด 1000 - - 2000 1000, - ช่องทางสมมติ 1000 อ้างอิงสมมติ 3 - -, "+
		"cash เงินสด 1000 - - 2000 1000, transfer - 1000 อ้างอิงสมมติ 3 - -, cash เงินสด 1000 - - 2000 1000, transfer ช่องทางสมมติ 1000 - 3 - -")
	equal(t, "BIL-01/S74 somebody who saw cash", s.reasons(t, 100, all(0, transfer, coins(1000).but(func(p *Payment) { p.ConfirmedBy = new(int64(99)) }))), wrong)
	equal(t, "BIL-01/S74 is nobody", s.rows(t, of(100)), "transfer ช่องทางสมมติ 1000 อ้างอิงสมมติ 3 - -, cash เงินสด 1000 - - 2000 1000")
	given := func(p *Payment) { p.Tendered, p.Change = new(int64(7)), new(int64(8)) }
	equal(t, "BIL-01/S74 what is only of cash, and less than nothing", s.reasons(t, 101, all(0, transfer.but(given), seenBy(3, "gold", 1000).but(given), coins(-5), coins(10), seenBy(3, "card", -5))), wrong)
	equal(t, "BIL-01/S74 is null", s.rows(t, of(101)), "transfer ช่องทางสมมติ 1000 อ้างอิงสมมติ 3 - -, - ช่องทางสมมติ 1000 อ้างอิงสมมติ 3 - -, cash เงินสด - - - 995 1000, cash เงินสด 10 - - 1010 1000, card ช่องทางสมมติ - อ้างอิงสมมติ 3 - -")
	equal(t, "BIL-01/S13 BIL-01/S74 not of a bill from before", s.reasons(t, 102, with(sold(soaps(2, 1000)), func(b *Bill) { b.Cash = &Cash{new(int64(-5)), new(int64(-6)), new(int64(-1))} })), other+"0:change_other ")
	equal(t, "BIL-01/S13 BIL-01/S74 which is as it was sent", s.rows(t, of(102)), "cash - -5 - - -6 -1")
	equal(t, "BIL-01/S75 only the bill says what was rounded", s.rows(t, "select concat_ws(' ', s.total, s.rounding, l.total, coalesce(l.discount, 0), p.total) from sale.sale s join sale.sale_line l on l.sale_id = s.id join sale.sale_priced p on p.sale_id = s.id and p.line_id is null where s.rounding between -99 and -1 and s.total = 2000 and s.id = (select min(id) from sale.sale where rounding = -99)"), "2000 -99 2000 0 2000")
}

func TestRoundingOfTheShop(t *testing.T) {
	s := setup(t)
	s.run(t, more+";"+crew+";"+rounds(2, 25, "2026-01-01Z"))
	const wrong, changed, before, after = "0:rounding_wrong ", "0:rounding_changed ", "2026-05-01Z", "2026-07-01Z"
	event := byte(0)
	is := func(what, want string, b Bill) {
		t.Helper()
		event++
		equal(t, what, s.reasons(t, event, b), want)
	}
	// of is a bill of 20 baht with so much on a card, and the rest in cash in two parts with this between them.
	of := func(card, rounded int64) Bill {
		return pays(sold(soaps(2, 1000)), rounded, coins(100), seenBy(3, "card", card), coins(1900-card+rounded))
	}
	is("BIL-01/S111 nobody set it, and another shop did", wrong, of(1010, -15))
	is("BIL-01/S113 nobody set it", "", of(1010, 0))
	for _, one := range []struct {
		step  int
		right int64 // of 9.90 baht in cash
		wrong []int64
	}{{25, -15, []int64{-14, -25, -40, -90}}, {50, -40, []int64{-15, -39, -90}}, {100, -90, []int64{-15, -40, -89}}, {0, 0, []int64{-15, -40, -90}}} {
		s.run(t, rounds(1, one.step, before))
		is(fmt.Sprintf("BIL-01/S110 to %d", one.step), "", of(1010, one.right))
		for _, other := range one.wrong {
			is(fmt.Sprintf("BIL-01/S111 to %d, by %d", one.step, other), wrong, of(1010, other))
		}
		is(fmt.Sprintf("BIL-01/S113 it could be to %d", one.step), "", of(1010, 0))
		is("BIL-01/S113 it does not say", "", with(of(1010, 0), func(b *Bill) { b.Rounding = nil }))
	}
	s.run(t, rounds(1, 50, before))
	is("BIL-01/S111 out of the total, which needs none", wrong, of(1010, -10))
	for _, step := range []int{0, 50, 100} {
		s.run(t, rounds(1, step, after))
		is(fmt.Sprintf("BIL-01/S112 %d since", step), changed, of(1010, -40))
		is("BIL-01/S112 what no shop gives", wrong, of(1010, -41))
		is("BIL-01/S113 changed since", "", of(1010, 0))
	}
	s.run(t, "insert into org.pay_channel (shop_id, name, method, needs_reference, retired_at, created_by, updated_by) values (1, 'ช่องทางสมมติ', 'card', true, now(), 1, 1)")
	is("BIL-01/S115 a channel that is not in use any more, without its reference", "", with(of(1010, 0), func(b *Bill) { b.Payments[1].Reference = nil }))
	s.run(t, rounds(1, 50, before)+"; insert into org.shop_setting (shop_id, key, value, updated_at) values (1, 'theme', 'sea', '"+after+"')")
	is("BIL-01/S112 something else changed since", "", of(1010, -40))
	is("BIL-01/S73 nobody knows how much came in cash", "0:not_paid ", with(of(1010, -40), func(b *Bill) { b.Payments[0].Amount, b.Payments[2].Amount = nil, nil }))
	never := func(b *Bill) { b.SoldAt = "x" }
	is("BIL-01/S114 not what the shop set", "0:sold_at_wrong ", with(of(1010, -90), never))
	is("BIL-01/S114 what no shop gives", "0:sold_at_wrong "+wrong, with(of(1010, -89), never))
}

func TestCashRoundingAsOnTheTerminal(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/cash-rounding.json")
	var file struct {
		About []string
		Cases []struct {
			Name                                string
			Total, Others, Step, Rounding, Cash int64
			Wrong                               []int64
		}
	}
	in := json.NewDecoder(bytes.NewReader(text))
	in.DisallowUnknownFields()
	if err := errors.Join(err, in.Decode(&file)); err != nil || len(file.Cases) == 0 {
		t.Fatal("PAY-05/S3 no cases ", err)
	}
	for _, c := range file.Cases {
		by := func(rounded int64) Bill {
			return pays(Bill{Total: &c.Total}, rounded, seenBy(1, "card", c.Others), coins(c.Total-c.Others+rounded))
		}
		if right := by(c.Rounding); !right.isRoundedTo(c.Step) || *right.Payments[1].Amount != c.Cash {
			t.Errorf("PAY-05/S3 BIL-01/S110 %s: %d is refused", c.Name, c.Rounding)
		}
		for _, other := range c.Wrong {
			if by(other).isRoundedTo(c.Step) {
				t.Errorf("PAY-05/S3 BIL-01/S111 %s: %d is right", c.Name, other)
			}
		}
	}
}

func TestSendManyPayments(t *testing.T) {
	dbtest.Alone(t, "it reads the log of the program")
	s := setup(t)
	s.run(t, rounds(1, 50, "2026-01-01Z"))
	s.receive(t, 1, 2, 100, new("2099-12-31"), nil)
	old := bill(1, soaps(1, 1000)) // as every device sent it before
	text := body(old)
	if strings.Contains(text, "payments") || strings.Contains(text, "rounding") {
		t.Fatal("BIL-01/S79 ", text)
	}
	equal(t, "BIL-01/S79", s.send(t, 1, event(1), "1", text), `{"result":"recorded","billId":1,"checks":0}`)
	equal(t, "BIL-01/S79 again", s.send(t, 1, event(1), "1", text), `{"result":"same","billId":1,"checks":0}`)
	equal(t, "BIL-01/S79 its content, and no rounding", s.rows(t, "select content::text || coalesce(rounding::text, ' -') from sale.sale"), text+" -")
	equal(t, "BIL-01/S79 in cash", s.rows(t, fmt.Sprintf(payments, event(1))), "cash - 1000 - - 2000 1000")

	migration, err := os.ReadFile("../../../db/migrations/00069_sale_payments.sql")
	if err != nil {
		t.Fatal(err)
	}
	up, down, _ := strings.Cut(string(migration), "-- +goose Down")
	s.run(t, down+up)
	equal(t, "BIL-01/S79 what was there before", s.rows(t, "select concat_ws(' ', p.sale_id, p.method, p.amount, coalesce(s.rounding::text, '-')) from sale.sale_payment p join sale.sale s on s.id = p.sale_id order by p.id"), "1 cash 1000 -")
	equal(t, "BIL-01/S79 once more", s.send(t, 1, event(1), "1", text), `{"result":"same","billId":1,"checks":0}`)

	b := pays(bill(2, soaps(2, 1000)), -25, coins(500), seenBy(1, "transfer", 700), seenBy(1, "card", 775))
	whole := body(b)
	equal(t, "BIL-01/S72", s.send(t, 1, event(2), "2", whole), `{"result":"recorded","billId":4,"checks":0}`)
	equal(t, "BIL-01/S72 again", s.send(t, 1, event(2), "2", whole), `{"result":"same","billId":4,"checks":0}`)
	equal(t, "BIL-01/S72 all that it said", s.rows(t, "select content::text from sale.sale where id = 4"), whole)
	equal(t, "BIL-01/S72 the last payment is another one", s.send(t, 1, event(2), "2", strings.Replace(whole, `"method":"card"`, `"method":"other"`, 1)), `{"result":"other","billId":4,"checks":1}`)
	equal(t, "BIL-01/S72 three payments", s.rows(t, "select count(*)::text from sale.sale_payment where sale_id = 4"), "3")
	if queue := body(s.page(t, owner, nil)); strings.Contains(queue, "อ้างอิงสมมติ") || strings.Contains(queue, "ช่องทางสมมติ") {
		t.Error("BIL-01/S80 the queue says ", queue)
	}

	// PostgreSQL gives all of a row that it refuses, with what somebody typed.
	s.run(t, "alter table sale.sale_payment add constraint made_up check (method <> 'card') not valid")
	dir := t.TempDir()
	done := log.Open(dir)
	got := s.send(t, 1, event(3), "3", body(pays(bill(3, soaps(1, 1000)), 0, seenBy(1, "card", 1000))))
	done()
	equal(t, "BIL-01/S19 BIL-01/S80 a payment that cannot be kept", got, keptAnswer)
	var written string
	files := os.DirFS(dir)
	names, err := fs.Glob(files, "*")
	for _, name := range names {
		text, wrong := fs.ReadFile(files, name)
		written, err = written+string(text), errors.Join(err, wrong)
	}
	if err != nil || !strings.Contains(written, "a bill could not be recorded") || strings.Contains(written, "สมมติ") {
		t.Error("BIL-01/S80 the log has ", written, err)
	}
}

func TestPaymentsThatCannotBeRead(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 100, new("2099-12-31"), nil)
	good := body(pays(bill(1, soaps(2, 1000)), 0, coins(1000), seenBy(1, "transfer", 1000)))
	many := pays(bill(1, soaps(1, 1000)), 0, slices.Repeat([]Payment{{}}, 1000)...)
	for i, one := range []struct{ what, body, want string }{
		{"a text for the amount", strings.Replace(good, `"amount":1000`, `"amount":"1000"`, 1), "kept unreadable"},
		{"half a satang", strings.Replace(good, `"rounding":0`, `"rounding":-0.5`, 1), "kept unreadable"},
		{"too much for a number", strings.Replace(good, `"amount":1000`, `"amount":9223372036854775808`, 1), "kept unreadable"},
		{"no list", strings.Replace(good, `"payments":[`, `"payments":{"x":[`, 1) + "}", "kept unreadable"},
		{"too many", body(many), "kept too_much"},
		{"a field that nobody knows", strings.Replace(good, `"method":"transfer"`, `"method":"transfer","slip":"x"`, 1), "recorded unknown_fields"},
		{"null twice, and one without a field", good[:strings.Index(good, `"payments":`)] + `"payments":[null,null,{}],"rounding":null}`, "recorded unknown"},
		{"no payments at all", good[:strings.Index(good, `"payments":`)] + `"payments":null,"rounding":null}`, "recorded unknown"},
	} {
		result, reason, _ := strings.Cut(one.want, " ")
		for n, is := range []string{result, map[string]string{"kept": "kept", "recorded": "same"}[result]} {
			if got := s.send(t, 1, event(i+1), fmt.Sprint(i+1), one.body); !strings.HasPrefix(got, `{"result":"`+is) {
				t.Errorf("BIL-01/S80 %s, time %d: %s", one.what, n+1, got)
			}
		}
		if reason != "unknown" {
			equal(t, "BIL-01/S80 all of it, "+one.what, s.rows(t, "select concat_ws(' ', why, convert_from(body, 'UTF8')) from sale.sale_sent where event_id = '"+event(i+1)+"' and body is not null"), reason+" "+one.body)
		}
	}
	equal(t, "BIL-01/S80 null", s.rows(t, fmt.Sprintf(whyNot, event(7)))+"|"+s.rows(t, fmt.Sprintf(payments, event(7))), "bill_no_used not_paid payment_wrong confirmer_unknown|- - - - - - -, - - - - - - -, - - - - - - -")
	equal(t, "BIL-01/S80 none", s.rows(t, fmt.Sprintf(whyNot, event(8)))+"|"+s.rows(t, fmt.Sprintf(payments, event(8))), "bill_no_used not_paid|")
}

func TestWhoConfirmedAPayment(t *testing.T) {
	s, before := twice(t, func(shop) {})
	of := func(no int, with SoldWith, soldAt string, who ...int64) string {
		b := bill(no)
		b.Cash, b.SoldAt = nil, soldAt
		for _, one := range who {
			b.Lines, b.Payments = append(b.Lines, pieces(2, 1)), append(b.Payments, seenBy(one, "card", 1000))
		}
		b.Total = sum(b.Lines)
		s.sendWith(t, with, 1, event(no), "A", fmt.Sprint(no), body(b))
		return s.rows(t, fmt.Sprintf("select concat_ws(' ', s.parties, s.has_all_parties, (select string_agg(coalesce(p.confirmed_by::text, '-'), ',' order by p.id) from sale.sale_payment p where p.sale_id = s.id), (select string_agg(c.why, ' ' order by c.id) from sale.sale_check c where c.sale_id = s.id)) from sale.sale s where s.event_id = '%s'", event(no)))
	}
	soon := time.Now().Add(time.Minute).Format(time.RFC3339) // after the new person came
	equal(t, "BIL-01/S77 a number that is of somebody else now, twice and apart", of(1, before, soon, 3, 3, 1, 3), "{1} f -,-,1,- confirmer_not_here")
	equal(t, "BIL-01/S77 that nobody has", of(2, before, soon, 1, 4), "{1} f 1,- confirmer_not_here")
	equal(t, "BIL-01/S77 nobody knows when", of(3, before, "x", 1, 3), "{1} f 1,- sold_at_wrong confirmer_not_here")
	equal(t, "BIL-01/S77 the same person", of(4, before, soon, 1), "{1} t 1")
	equal(t, "BIL-01/S77 of now", of(5, SoldWith{}, soon, 3), "{1,3} t 3")

	s = withClosers(t)
	s.send(t, 1, event(1), "1", body(pays(bill(1, soaps(2, 1000)), 0, coins(500), seenBy(1, "card", 700), seenBy(3, "card", 700))))
	ref := s.ref(t, 3)
	equal(t, "BIL-01/S78 who saw the money, and somebody else", s.closes(t, 3, ref, why)+" "+s.closes(t, 4, ref, why), "own_bill สมมติ สี่ false")
	s.send(t, 1, event(2), "2", body(pays(bill(2, soaps(1, 1000)), 0, coins(500), seenBy(3, "card", 500).but(func(p *Payment) { p.ConfirmedBy = nil }))))
	equal(t, "BIL-01/S78 nobody says who", s.closes(t, 3, s.ref(t, 3), why), "สมมติ สาม unknown")
	s.send(t, 1, event(3), "3", body(pays(bill(3, soaps(1, 1000)), 0, coins(1000).but(func(p *Payment) { p.ConfirmedBy = new(int64(3)) }))))
	equal(t, "BIL-01/S74 BIL-01/S78 who saw cash is no party", s.closes(t, 3, s.ref(t, 3), why), "สมมติ สาม false")
	for i, one := range []struct{ payments, want string }{
		{`{}`, "สมมติ สาม unknown"}, {`"x"`, "สมมติ สาม unknown"}, {`[7,{"method":"card","confirmedBy":1}]`, "สมมติ สาม unknown"}, {`[{"method":"card","confirmedBy":1},7,{"method":"card","confirmedBy":3}]`, "own_bill"},
		{`[{"method":"card","confirmedBy":"3"}]`, "สมมติ สาม unknown"}, {`[{"method":"card","confirmedBy":1}]`, "สมมติ สาม false"}, {`null`, "สมมติ สาม false"},
	} {
		s.send(t, 1, event(i+10), "9", `{"seller":1,"lines":[],"payments":`+one.payments+`}`)
		equal(t, "BIL-01/S78 "+one.payments, s.closes(t, 3, s.ref(t, 3), why), one.want)
	}
}
