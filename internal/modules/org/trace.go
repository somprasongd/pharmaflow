package org

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// tracedTable is a table that the page of the trace may show (docs/design/12-api-design.md section 9). What is not here
// is not in an answer, and takes every other row of its save with it. So nothing of wages, employment or health may come
// here, and of platform.file_object only once a reader looks at the kind of each file. Those tables that only the group
// or the legal entity has are here for the saves that also change a row of the shop: their own rows are never sent.
type tracedTable struct {
	kind    orgapi.TraceKind
	label   string
	subject string // the column with the number of the person, the device or the way to pay that it is about, or none
	fields  []tracedField
}

type tracedField struct {
	column, label string
	kind          orgapi.TraceFieldType
}

const (
	personField orgapi.TraceFieldType = "person" // the number of somebody. The answer has the name, as a text
	answerField orgapi.TraceFieldType = "answer" // one of answerNames. The answer has the Thai, as a text
	methodField orgapi.TraceFieldType = "method" // the same with methodNames
	postField   orgapi.TraceFieldType = "post"   // the same with postNames
	satangField orgapi.TraceFieldType = "satang" // the answer has it in baht, as a text
	clockField  orgapi.TraceFieldType = "clock"  // the minute of a day. The answer has 18:00, as a text
	daysField   orgapi.TraceFieldType = "days"   // days of the week, added up as in cash.shift_cutoff. The answer has their Thai, as a text
	cutoffField orgapi.TraceFieldType = "cutoff" // one of cutoffNames. The answer has the Thai, as a text
	digitsField orgapi.TraceFieldType = "digits" // the end of a number that is not shown, and none is said as such
)

var traced = map[string]tracedTable{
	"org.shop": {orgapi.TraceKindShop, "ข้อมูลร้าน", "", []tracedField{
		{"name", "ชื่อร้าน", orgapi.FieldText}, {"address_short", "ที่อยู่แบบสั้น", orgapi.FieldText}, {"tax_address", "ที่อยู่ในเอกสารภาษี", orgapi.FieldText},
		{"province", "จังหวัด", orgapi.FieldText}, {"phone", "โทรศัพท์", orgapi.FieldText}, {"license_no", "เลขที่ใบอนุญาตร้าน", orgapi.FieldText},
		{"license_hours", "เวลาทำการตามใบอนุญาต", orgapi.FieldText}, {"tax_branch", "สาขาตามทะเบียนภาษี", orgapi.FieldText}}},
	"org.shop_setting": {orgapi.TraceKindSettings, "ค่าตั้งของร้าน", "", []tracedField{{"value", "ค่าที่ตั้ง", orgapi.FieldSetting}}},
	"org.shop_option":  {orgapi.TraceKindSettings, "เรื่องที่ยังไม่มีคนยืนยัน", "", []tracedField{{"enabled", "เปิดอยู่", orgapi.FieldYesNo}}},
	"org.shop_option_answer": {orgapi.TraceKindSettings, "คำตอบที่ร้านได้มา", "", []tracedField{
		{"answer", "คำตอบ", answerField}, {"answered_on", "วันที่ตอบ", orgapi.FieldDay}}},
	"org.pay_channel": {orgapi.TraceKindSettings, "ช่องทางรับเงิน", "id", []tracedField{
		{"name", "ชื่อช่องทาง", orgapi.FieldText}, {"method", "วิธี", methodField}, {"promptpay_id", "เลขพร้อมเพย์", orgapi.FieldText}, {"promptpay_last4", "4 ตัวท้ายของเลขพร้อมเพย์", digitsField},
		{"needs_reference", "ต้องใส่เลขอ้างอิง", orgapi.FieldYesNo}, {"retired_at", "เลิกใช้เมื่อ", orgapi.FieldTime}}},
	"cash.cutoff_plan": {orgapi.TraceKindSettings, "การปิดยอด", "", []tracedField{
		{"mode", "เมื่อถึงเวลา", cutoffField}, {"count_minutes", "บอกเจ้าของเมื่อไม่นับเงินเกินกี่นาที", orgapi.FieldText}}},
	"cash.shift_cutoff": {orgapi.TraceKindSettings, "เวลาปิดยอด", "", []tracedField{
		{"minute", "เวลา", clockField}, {"weekdays", "วัน", daysField}, {"is_on", "เปิดใช้", orgapi.FieldYesNo}}},
	"org.staff_shop": {orgapi.TraceKindStaff, "บทบาทในสาขานี้", "staff_id", []tracedField{
		{"role", "บทบาท", orgapi.FieldRole}, {"valid_until", "วันสุดท้าย", orgapi.FieldDay}}},
	"org.staff_permission": {orgapi.TraceKindStaff, "สิทธิ์ที่ตั้งให้รายคน", "staff_id", []tracedField{
		{"permission", "สิทธิ์", orgapi.FieldRight}, {"allowed", "ให้ทำได้", orgapi.FieldYesNo}}},
	"org.pharmacist_post": {orgapi.TraceKindStaff, "ผู้มีหน้าที่ปฏิบัติการหรือผู้แทน", "staff_id", []tracedField{
		{"type", "ชนิด", postField}, {"replaces_staff_id", "แทนใคร", personField}, {"starts_on", "วันเริ่ม", orgapi.FieldDay}, {"ends_on", "วันสิ้นสุด", orgapi.FieldDay},
		{"notified_on", "วันที่แจ้ง", orgapi.FieldDay}, {"replaces_id", "แทนรายการที่บันทึกเมื่อ", orgapi.FieldTime}, {"is_cancelled", "ยกเลิก", orgapi.FieldYesNo}}},
	"org.device": {orgapi.TraceKindDevice, "เครื่อง", "id", []tracedField{
		{"code", "รหัสเครื่อง", orgapi.FieldText}, {"name", "ชื่อเครื่อง", orgapi.FieldText}, {"revoked_at", "เพิกถอนเมื่อ", orgapi.FieldTime},
		{"revoked_by", "คนที่เพิกถอน", personField}, {"color_mode", "โหมดสี", orgapi.FieldColorMode}}},
	"org.device_session": {orgapi.TraceKindDevice, "การเข้าใช้ของเครื่อง", "device_id", []tracedField{
		{"staff_id", "เข้าใช้ด้วยบัญชีของ", personField}, {"ended_at", "ออกเมื่อ", orgapi.FieldTime}, {"ended_by", "คนที่ให้ออก", personField}}},
	"sale.sale_return": {orgapi.TraceKindBill, "ใบคืนสินค้า", "", []tracedField{
		{"sale_id", "เลขภายในของบิล", orgapi.FieldText}, {"n", "ลำดับใบคืนของบิล", orgapi.FieldText}, {"amount", "คืนเงิน", satangField}, {"is_void", "ยกเลิกทั้งบิล", orgapi.FieldYesNo},
		{"returned_by", "คนที่คืนตอนไม่มีเซิร์ฟเวอร์", personField}}},

	"org.staff":        {orgapi.TraceKindStaff, "พนักงาน", "id", nil}, // also of the shop when something happened to a person, such as pauseLifted
	"org.account":      {orgapi.TraceKindStaff, "บัญชีของเจ้าของ", "", nil},
	"org.pin_code":     {orgapi.TraceKindStaff, "รหัสตั้ง PIN", "", nil}, // a new password ends the codes of its owner
	"org.legal_entity": {orgapi.TraceKindShop, "นิติบุคคล", "", nil},
	"org.organization": {orgapi.TraceKindShop, "กลุ่มร้าน", "", nil},
}

// lookedAt is tables that only an event is about: somebody looked at a row, and none changed.
var lookedAt = map[string]tracedTable{
	"sale.sale":      {orgapi.TraceKindBill, "บิล", "", nil},
	"sale.sale_sent": {orgapi.TraceKindBill, "ของที่เครื่องส่งมาและยังไม่เป็นบิล", "", nil},
}

// showable is what traced, lookedAt and Sentences let through.
var showable = func() audit.List {
	l := audit.List{Tables: map[string][]string{}, Actions: slices.Sorted(maps.Keys(Sentences))}
	for table := range lookedAt {
		l.Tables[table] = []string{}
	}
	for table, about := range traced {
		l.Tables[table] = []string{}
		for _, f := range about.fields {
			l.Tables[table] = append(l.Tables[table], f.column)
		}
	}
	return l
}()

// withoutBills is showable for who cannot open every bill of the shop: nothing of a bill, not even that something is left out.
var withoutBills = func() audit.List {
	l := audit.List{Tables: maps.Clone(showable.Tables)}
	maps.DeleteFunc(l.Tables, func(table string, _ []string) bool {
		return traced[table].kind == orgapi.TraceKindBill || lookedAt[table].kind == orgapi.TraceKindBill
	})
	l.Actions = slices.DeleteFunc(slices.Clone(showable.Actions), func(action string) bool { return strings.HasPrefix(action, "bill.") || action == labelSeen })
	return l
}()

// trace reads one page of what was changed in this shop. It asks for the right again in the transaction that reads:
// what the request was let in with may be gone by now.
func (s *Service) trace(ctx context.Context, who db.Actor, p orgapi.ListTraceParams) (out orgapi.TracePage, err error) {
	q := audit.Question{Since: p.Since, Until: p.Until, Staff: p.StaffId}
	if p.Page != nil {
		q.Page = *p.Page
	}
	if p.About != nil {
		if !p.About.Valid() {
			return out, problem.Wrong(problem.Field{Name: "about", Message: "โปรแกรมรุ่นนี้ไม่มีรายการชนิดนี้"})
		}
		for _, some := range []map[string]tracedTable{traced, lookedAt} {
			for table, about := range some {
				if about.kind == *p.About {
					q.Tables = append(q.Tables, table)
				}
			}
		}
	}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		me, err := readAuthority(ctx, orgdb.New(r), who.Staff)
		if err != nil {
			return err
		}
		show := showable
		if !me.allBills || me.held[Sell] == "" && me.held[ViewSales] == "" { // the last two: as SeesBills
			show = withoutBills
		}
		saves, next, err := audit.OfShop(ctx, r, show, q)
		if errors.Is(err, audit.ErrPage) {
			return problem.Wrong(problem.Field{Name: "page", Message: "เปิดหน้านี้ไม่ได้ เริ่มดูใหม่ตั้งแต่หน้าแรก"})
		} else if err != nil {
			return err
		}
		known, err := namesFor(ctx, orgdb.New(r), saves)
		if err != nil {
			return err
		}
		out.Saves = []orgapi.TraceSave{}
		for _, one := range saves {
			out.Saves = append(out.Saves, known.save(one))
		}
		if next != "" {
			out.Next = &next
		}
		return nil
	})
	return out, err
}

// names are what people, devices and ways to pay are called now, by their numbers.
type names struct {
	people, devices, channels map[int64]string
	replaced                  map[int64]string    // when a post was saved that another one took the place of
	subjects                  map[audit.Row]int64 // whom or which device a row is about, when the row is still there
}

func namesFor(ctx context.Context, q *orgdb.Queries, saves []audit.Save) (n names, err error) {
	n = names{map[int64]string{}, map[int64]string{}, map[int64]string{}, map[int64]string{}, map[audit.Row]int64{}}
	var ids []int64
	for _, one := range saves {
		for _, e := range one.Entries {
			ids = append(ids, e.ID)
		}
	}
	rows, err := q.TracedRows(ctx, ids)
	if err != nil {
		return n, err
	}
	for _, row := range rows {
		n.subjects[audit.Row{Table: row.Entity, ID: row.ID}] = row.Subject
	}
	replaced, err := q.ReplacedPosts(ctx, ids)
	if err != nil {
		return n, err
	}
	for _, one := range replaced {
		n.replaced[one.ID] = one.CreatedAt.Time.Format(time.RFC3339)
	}
	staff, err := q.NamesOfStaff(ctx)
	if err != nil {
		return n, err
	}
	for _, one := range staff {
		n.people[one.ID] = one.Name
	}
	channels, err := q.ReadPayChannels(ctx)
	if err != nil {
		return n, err
	}
	for _, one := range channels {
		n.channels[one.ID] = one.Name
	}
	devices, err := q.NamesOfDevices(ctx)
	for _, one := range devices {
		n.devices[one.ID] = one.Name
	}
	return n, err
}

// called is nil for a number that nobody knows, and for none.
func called(names map[int64]string, id int64) *string {
	if name, ok := names[id]; ok {
		return &name
	}
	return nil
}

func number(value *string) int64 {
	if value == nil {
		return 0
	}
	id, _ := strconv.ParseInt(*value, 10, 64)
	return id
}

func (n names) save(s audit.Save) orgapi.TraceSave {
	out := orgapi.TraceSave{At: s.At, Who: called(n.people, s.Staff), IsSystem: s.Staff == 0, Device: called(n.devices, s.Device), Did: []orgapi.TraceDeed{}, Rows: []orgapi.TraceRow{}, MoreRows: s.MoreRows}
	for _, e := range s.Entries {
		did := orgapi.TraceDeed{Sentence: Sentences[e.Action]}
		if e.Reason != "" {
			did.Reason = &e.Reason
		}
		if !slices.ContainsFunc(out.Did, func(d orgapi.TraceDeed) bool { return d.Sentence == did.Sentence && same(d.Reason, did.Reason) }) {
			out.Did = append(out.Did, did)
		}
		if e.Table != "" {
			out.Rows = append(out.Rows, n.row(e, s.Staff))
		}
	}
	return out
}

// staff: who did it. 0: a job of the server.
func (n names) row(e audit.Entry, staff int64) orgapi.TraceRow {
	if about, isLook := lookedAt[e.Table]; isLook {
		return orgapi.TraceRow{Kind: about.kind, Label: about.label, Change: orgapi.TraceRowChange(e.Change), Fields: []orgapi.TraceField{{Label: map[string]string{"sale.sale": "เลขภายในของบิล", "sale.sale_sent": "เลขภายใน"}[e.Table], Type: orgapi.FieldText, IsKept: true, After: new(strconv.FormatInt(e.ID, 10))}}}
	}
	about := traced[e.Table]
	out := orgapi.TraceRow{Kind: about.kind, Label: about.label, Name: n.subject(e), Change: orgapi.TraceRowChange(e.Change), Fields: []orgapi.TraceField{}}
	for _, f := range about.fields {
		before, had := e.Before[f.column]
		after, has := e.After[f.column]
		if !had && !has && !slices.Contains(e.Other, f.column) {
			continue
		}
		if f.column == "returned_by" && before == nil && after == nil && staff != 0 { // with the server, and the save says who
			continue
		}
		if e.Table == "org.pharmacist_post" { // its rows are only added
			switch {
			case f.column == "is_cancelled" && after != nil && *after == "false", after == nil && (f.column == "replaces_id" || f.column == "replaces_staff_id"):
				continue // the first one, or of who is in charge, who stands in for nobody
			case f.column == "replaces_id":
				after = called(n.replaced, number(after))
			case after == nil:
				f.kind = orgapi.FieldText // not known, while a day of a role that is not there means that it has no end
			}
		}
		if f.kind == personField {
			f.kind, before, after = orgapi.FieldText, called(n.people, number(before)), called(n.people, number(after))
		}
		if words := map[orgapi.TraceFieldType]map[string]string{answerField: answerNames, methodField: methodNames, postField: postNames, cutoffField: cutoffNames}[f.kind]; words != nil {
			f.kind = orgapi.FieldText
			for _, is := range []**string{&before, &after} {
				if *is != nil {
					*is = orNil(words[**is])
				}
			}
		}
		if f.kind == clockField || f.kind == daysField { // its rows are only added and removed
			say := map[orgapi.TraceFieldType]func(int64) string{clockField: clockText, daysField: daysText}[f.kind]
			f.kind = orgapi.FieldText
			for _, is := range []**string{&before, &after} {
				if *is != nil {
					*is = new(say(number(*is)))
				}
			}
		}
		if f.kind == satangField { // its rows are only added
			f.kind = orgapi.FieldText
			if after != nil {
				satang := number(after)
				after = new(fmt.Sprintf("%d.%02d บาท", satang/100, satang%100))
			}
		}
		if f.kind == digitsField {
			f.kind = orgapi.FieldText
			if before == nil && after == nil { // a new channel without a number
				continue
			}
			if had && before == nil {
				before = new("ไม่มี")
			}
			if has && after == nil {
				after = new("ไม่มี")
			}
		}
		out.Fields = append(out.Fields, orgapi.TraceField{Label: f.label, Type: f.kind, IsKept: had || has, Before: before, After: after})
	}
	return out
}

var cutoffNames = map[string]string{"cut": "ตัดยอดเอง", "remind": "เตือนอย่างเดียว"}

func clockText(minute int64) string { return fmt.Sprintf("%02d:%02d", minute/60, minute%60) }

func daysText(days int64) string {
	if days == 127 {
		return "ทุกวัน"
	}
	var names []string
	for i, name := range []string{"จ", "อ", "พ", "พฤ", "ศ", "ส", "อา"} {
		if days&(1<<i) != 0 {
			names = append(names, name)
		}
	}
	return strings.Join(names, " ")
}

// subject is the name of the person, device or way to pay that a row is about. An update says only what changed, so the row itself
// has to say it, and nobody knows any more when that is gone.
func (n names) subject(e audit.Entry) *string {
	about := traced[e.Table]
	id := max(n.subjects[e.Row], number(e.Before[about.subject]), number(e.After[about.subject]))
	switch about.subject {
	case "id":
		id = e.ID
	case "":
		return nil
	}
	switch about.kind {
	case orgapi.TraceKindDevice:
		return called(n.devices, id)
	case orgapi.TraceKindSettings:
		return called(n.channels, id)
	}
	return called(n.people, id)
}
