package org

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func TestPayChannels(t *testing.T) {
	s, owner, _, _ := shopWithTwoTills(t)
	me, she, there := on(1, boss, 1), on(1, manager, 1), on(3, other, 3)
	type channel = orgapi.PayChannelToSave
	is := func(what, want string, who db.Actor, id int64, c channel) {
		t.Helper()
		if id > 0 {
			c.Id = &id
		}
		if c.Method == "" {
			c.Method = "transfer"
		}
		if got := said(s.savePayChannel(t.Context(), who, c)); got != want {
			t.Errorf("%s: %q, want %q", what, got, want)
		}
	}
	const ok = "<nil>"
	now := func(what, want string) {
		t.Helper()
		if got := rows(t, owner, "select concat_ws(' ', id, shop_id, name, method, needs_reference, retired_at is not null, version, updated_by) from org.pay_channel order by id"); got != want {
			t.Errorf("%s got\n%s\nwant\n%s", what, got, want)
		}
	}
	// Each one that was refused for its name took a number.
	is("PAY-05/S7 added", ok, me, 0, channel{Name: " ธนาคาร  สมมติ ", NeedsReference: true})
	is("PAY-05/S10 sent again", ok, me, 0, channel{Name: "ธนาคาร สมมติ", NeedsReference: true})
	is("PAY-05/S8 by somebody else", "name_used", she, 0, channel{Name: "ธนาคาร สมมติ", NeedsReference: true})
	is("PAY-05/S7 another", ok, me, 0, channel{Name: "Card 1234", Method: "card"})
	is("PAY-05/S8 the case", "name_used", me, 0, channel{Name: "card 1234", Method: "card"})
	is("PAY-05/S8 of another shop", ok, there, 0, channel{Name: "Card 1234", Method: "card"})
	is("PAY-05/S8 changed to one in use", "name_used", me, 3, channel{Name: "ธนาคาร สมมติ", Version: 1})
	is("PAY-05/S7 out of use", ok, she, 1, channel{Name: "ธนาคาร สมมติ", NeedsReference: true, IsRetired: true, Version: 1})
	is("PAY-05/S10 sent again", ok, she, 1, channel{Name: "ธนาคาร สมมติ", NeedsReference: true, IsRetired: true, Version: 1})
	is("PAY-05/S10 somebody was first", "changed", me, 1, channel{Name: "ใหม่", Version: 1})
	is("PAY-05/S8 as one out of use", ok, me, 3, channel{Name: "ธนาคาร สมมติ", Method: "other", Version: 1})
	is("PAY-05/S8 back into use", "name_used", me, 1, channel{Name: "ธนาคาร สมมติ", Version: 2})
	is("PAY-05/S7 back into use", ok, me, 1, channel{Name: "ใหม่", Version: 2})
	is("PAY-05/S11 of another shop", "not_found", me, 5, channel{Name: "x", Version: 1})
	is("PAY-05/S11 no right", said(ErrForbidden), on(1, helper, 1), 0, channel{Name: "x"})
	want := fmt.Sprintf("1 1 ใหม่ transfer f f 3 %d\n3 1 ธนาคาร สมมติ other f f 2 %[1]d\n5 3 Card 1234 card f f 1 %d", boss, other)
	now("PAY-05/S7", want)
	for who, want := range map[db.Actor]string{
		me:    `[{"id":1,"isRetired":false,"method":"transfer","name":"ใหม่","needsReference":false,"promptpayId":null,"version":3},{"id":3,"isRetired":false,"method":"other","name":"ธนาคาร สมมติ","needsReference":false,"promptpayId":null,"version":2}]`,
		there: `[{"id":5,"isRetired":false,"method":"card","name":"Card 1234","needsReference":false,"promptpayId":null,"version":1}]`,
	} {
		out, err := handlers{s}.ListPayChannels(WithCaller(t.Context(), Caller{Session: Session{Actor: who}}), orgapi.ListPayChannelsRequestObject{})
		if text, _ := json.Marshal(out); err != nil || string(text) != want {
			t.Errorf("PAY-05/S11 %d reads %s %v", who.Staff, text, err)
		}
	}

	for _, name := range []string{"", " ", "...", strings.Repeat("ก", 51), "123-4-56789-0", "โอน 0 8 1 2 3 4 5 6 7 8", "พร้อมเพย์ (081) 234-5678", "123–4—56789\u20110", "081,234,5678", "081•234•5678", "(๐๘๑) ๒๓๔,๕๖๗๘", "๐๘๑๒๓๔๕๖๗๘", "a\x00"} {
		is("PAY-05/S9 "+name, "invalid name", me, 0, channel{Name: name})
		is("PAY-05/S9 changed to "+name, "invalid name", me, 1, channel{Name: name, Version: 3})
	}
	is("PAY-05/S9 cash", "invalid method", me, 0, channel{Name: "x", Method: "cash"})
	is("PAY-05/S9 new and out of use", "invalid isRetired", me, 0, channel{Name: "x", IsRetired: true})
	if err := meanwhile(t, owner, "select from org.shop where id = 1 for no key update; update org.pay_channel set version = 4, name = 'ก่อน' where id = 1", func() error {
		return s.savePayChannel(t.Context(), me, channel{Id: new(int64(1)), Name: "หลัง", Method: "card", Version: 3})
	}); said(err) != "changed" {
		t.Errorf("PAY-05/S10 at the same moment: %v", err)
	}
	now("PAY-05/S10", strings.Replace(want, "ใหม่ transfer f f 3", "ก่อน transfer f f 4", 1))

	got := traceOf(t, s, me, about(orgapi.TraceKindSettings))
	if saves := strings.Split(got, "\n"); len(saves) != 5 || !strings.Contains(saves[4], `"sentence":"เพิ่มช่องทางรับเงิน"`) || !strings.Contains(saves[4], `{"after":"โอน","before":null,"isKept":true,"label":"วิธี","type":"text"}`) ||
		!strings.Contains(saves[2], `"label":"เลิกใช้เมื่อ","type":"time"`) || !strings.Contains(saves[1], `{"after":"อื่น ๆ","before":"บัตร","isKept":true,"label":"วิธี","type":"text"}`) || !strings.Contains(saves[1], `{"after":"ธนาคาร สมมติ","before":"Card 1234"`) ||
		!strings.Contains(saves[2], `"name":"ก่อน"`) || !strings.Contains(saves[1], `"name":"ธนาคาร สมมติ"`) {
		t.Errorf("PAY-05/S12 got\n%s", got)
	}
	done := strings.Split(rows(t, owner, "select distinct action from platform.audit_log where action like 'pay\\_channel.%' order by 1"), "\n")
	if known := slices.DeleteFunc(slices.Sorted(maps.Keys(Sentences)), func(action string) bool { return !strings.HasPrefix(action, "pay_channel.") }); !slices.Equal(done, known) {
		t.Errorf("PAY-05/S12 actions %v, sentences for %v", done, known)
	}
	exec(t, owner, "insert into org.pay_channel (shop_id, name, method, needs_reference, retired_at, created_by, updated_by) select 1, 'n' || n, 'card', false, now(), 1, 1 from generate_series(1, 28) n")
	is("PAY-05/S8 one more than 30", "too_many", me, 0, channel{Name: "x"})
	is("PAY-05/S8 one of the 30", ok, me, 6, channel{Name: "x", Version: 1})
	is("PAY-05/S8 only a space", "name_used", me, 6, channel{Name: "ธนาคารสมมติ", Version: 2})
	is("PAY-05/S9 a branch and the last four", ok, me, 6, channel{Name: "ธนาคารสมมติ สาขา 2 (1234)", Version: 2})
	if got := rows(t, owner, "select has_table_privilege('pharmaflow_app', 'org.pay_channel', 'delete')::text"); got != "false" {
		t.Error("PAY-05/S7 the server may remove one")
	}
}

func TestPromptPayNumber(t *testing.T) {
	s, owner, _, _ := shopWithTwoTills(t)
	me, she, there := on(1, boss, 1), on(1, manager, 1), on(3, other, 3)
	type channel = orgapi.PayChannelToSave
	is := func(what, want string, who db.Actor, id int64, c channel) {
		t.Helper()
		if id > 0 {
			c.Id = &id
		}
		if c.Method == "" {
			c.Method = "promptpay"
		}
		if got := said(s.savePayChannel(t.Context(), who, c)); got != want {
			t.Errorf("%s: %q, want %q", what, got, want)
		}
	}
	now := func(what, want string) {
		t.Helper()
		if got := rows(t, owner, "select concat_ws(' ', id, name, method, coalesce(promptpay_id, '-'), retired_at is not null, version) from org.pay_channel order by id"); got != want {
			t.Errorf("%s got\n%s\nwant\n%s", what, got, want)
		}
	}
	const ok, phone, person, wallet = "<nil>", "0800000000", "0000000000001", "000000000000002"
	is("PAY-02/S1 none", ok, me, 0, channel{Name: "ก"})
	is("PAY-02/S1 of another shop", ok, there, 0, channel{Name: "ก", PromptpayId: new("0900000009")})
	for i, each := range []struct{ typed, kept string }{{"080-000 0000", phone}, {"0-0000-00000-00-1", person}, {" ๐๐๐๐๐ ๐๐๐๐๐ ๐๐๐๐๒ ", wallet}, {" - ", "-"}, {"0600000000", "0600000000"}, {"0900000000", "0900000000"}} {
		is("PAY-02/S1 "+each.typed, ok, me, 1, channel{Name: "ก", PromptpayId: &each.typed, Version: int32(i) + 1})
		now("PAY-02/S1 "+each.typed, fmt.Sprintf("1 ก promptpay %s f %d\n2 ก promptpay 0900000009 f 1", each.kept, i+2))
	}
	const last = "1 ก promptpay 0900000000 f 7\n2 ก promptpay 0900000009 f 1"
	for _, typed := range []string{"080000000", "0200000000", "0700000000", "08000000000", "000000000000", "00000000000000", "0000000000000000", "+66800000000", "080000000x"} {
		is("PAY-02/S2 "+typed, "invalid promptpayId", me, 1, channel{Name: "ก", PromptpayId: &typed, Version: 7})
		if _, err := owner.Exec(t.Context(), "update org.pay_channel set promptpay_id = $1 where id = 1", typed); db.Violated(err) != "pay_channel_promptpay_id" {
			t.Errorf("PAY-02/S2 the database takes %s: %v", typed, err)
		}
	}
	for _, method := range []orgapi.PayMethod{"transfer", "card", "other"} {
		is("PAY-02/S2 with another method", "invalid promptpayId", me, 1, channel{Name: "ก", Method: method, PromptpayId: new(phone), Version: 7})
		if _, err := owner.Exec(t.Context(), "update org.pay_channel set method = $1 where id = 1", method); db.Violated(err) != "pay_channel_promptpay_only" {
			t.Errorf("PAY-02/S2 the database takes one with %s: %v", method, err)
		}
	}
	is("PAY-02/S3 somebody was first", "changed", she, 1, channel{Name: "ก", PromptpayId: new(phone), Version: 6})
	is("PAY-02/S15 there was none before", "changed", she, 1, channel{Name: "ก", PromptpayId: new(""), Version: 6})
	is("PAY-02/S5 no right", said(ErrForbidden), on(1, helper, 1), 1, channel{Name: "ก", PromptpayId: new(phone), Version: 7})
	is("PAY-02/S5 of another shop", "not_found", me, 2, channel{Name: "ก", PromptpayId: new(phone), Version: 1})
	now("PAY-02/S2 PAY-02/S3 PAY-02/S5", last)
	for who, want := range map[db.Actor]string{me: "0900000000", there: "0900000009"} {
		out, err := handlers{s}.ListPayChannels(WithCaller(t.Context(), Caller{Session: Session{Actor: who}}), orgapi.ListPayChannelsRequestObject{})
		if text, _ := json.Marshal(out); err != nil || strings.Count(string(text), `"id"`) != 1 || !strings.Contains(string(text), `"promptpayId":"`+want+`"`) {
			t.Errorf("PAY-02/S5 PAY-02/S14 %d reads %s %v", who.Staff, text, err)
		}
	}

	// A page from before says nothing of the number.
	is("PAY-02/S7 the name", ok, me, 1, channel{Name: "ข", Version: 7})
	is("PAY-02/S7 out of use", ok, me, 1, channel{Name: "ข", IsRetired: true, Version: 8})
	is("PAY-02/S7 back into use", ok, me, 1, channel{Name: "ข", Version: 9})
	is("PAY-02/S7 another method", "invalid method", me, 1, channel{Name: "ข", Method: "transfer", Version: 10})
	now("PAY-02/S7", "1 ข promptpay 0900000000 f 10\n2 ก promptpay 0900000009 f 1")

	exec(t, owner, "delete from platform.audit_log")
	number := func(typed string, version int32) channel {
		return channel{Name: "ข", PromptpayId: &typed, Version: version}
	}
	is("PAY-02/S6 the last four are the same", ok, me, 1, number(phone, 10))
	is("PAY-02/S3 sent again", ok, me, 1, number("080-0000000", 10))
	is("PAY-02/S6 other ones", ok, she, 1, number(person, 11))
	out := number(person, 12)
	out.IsRetired = true
	is("PAY-02/S3 out of use", ok, me, 1, out)
	is("PAY-02/S3 back into use", ok, me, 1, number(person, 13))
	now("PAY-02/S3", "1 ข promptpay 0000000000001 f 14\n2 ก promptpay 0900000009 f 1")
	out = number("", 14)
	out.Method = "transfer"
	is("PAY-02/S4 another method", ok, me, 1, out)
	is("PAY-02/S4 and back", ok, me, 1, channel{Name: "ข", Version: 15})
	now("PAY-02/S4", "1 ข promptpay - f 16\n2 ก promptpay 0900000009 f 1")
	is("PAY-02/S6 a new one", ok, me, 0, channel{Name: "ค", PromptpayId: new(wallet)})
	is("PAY-02/S3 the new one again", ok, me, 0, channel{Name: "ค", PromptpayId: new(wallet)})
	for _, method := range []orgapi.PayMethod{"transfer", "promptpay"} {
		is("PAY-02/S16 new, without a number", "name_used", me, 0, channel{Name: "ค", Method: method})
		is("PAY-02/S16 new, and says that it has none", "name_used", me, 0, channel{Name: "ค", Method: method, PromptpayId: new("")})
	}
	is("PAY-02/S3 without a number", ok, me, 0, channel{Name: "ง"})
	is("PAY-02/S3 without a number again", ok, me, 0, channel{Name: "ง"})

	got := traceOf(t, s, me, about(orgapi.TraceKindSettings))
	const changed, digits = `{"after":null,"before":null,"isKept":false,"label":"เลขพร้อมเพย์","type":"text"}`, `,"isKept":true,"label":"4 ตัวท้ายของเลขพร้อมเพย์","type":"text"}`
	want := []string{"", `{"after":"0002","before":null` + digits, "", changed + `,{"after":"ไม่มี","before":"0001"` + digits, "", "", changed + `,{"after":"0001","before":"0000"` + digits, changed}
	saves := strings.Split(got, "\n")
	if len(saves) != len(want) {
		t.Fatalf("PAY-02/S6 PAY-02/S3 %d saves, want %d:\n%s", len(saves), len(want), got)
	}
	for i, save := range saves {
		if !strings.Contains(save, want[i]) || strings.Contains(save, "เลขพร้อมเพย์") != (want[i] != "") || strings.Contains(save, "4 ตัวท้าย") != strings.Contains(want[i], "4 ตัวท้าย") {
			t.Errorf("PAY-02/S6 save %d has not only %s:\n%s", i, want[i], save)
		}
	}
	log := rows(t, owner, "select a::text from platform.audit_log a")
	for _, never := range []string{phone, person, wallet, "0900000000"} {
		if strings.Contains(log+got, never) {
			t.Errorf("PAY-02/S6 %s is in the trace", never)
		}
	}
}
