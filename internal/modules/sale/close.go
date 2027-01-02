package sale

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const queueClosed = "bill_queue.closed"

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{queueClosed: "ปิดรายการในคิวตรวจบิล", productsAdded: "เพิ่มสินค้าที่มากับบิลจากหน้าขาย", lineMerged: "บอกจากบิลว่าสินค้าที่เครื่องเพิ่มเป็นของเดียวกับสินค้าใดของร้าน", personSeen: "เปิดดูฉลากที่มีชื่อหรืออายุผู้รับยา", reasonsSeen: "เปิดดูเหตุผลที่เภสัชกรข้ามด่านความปลอดภัย", customerBillsSeen: "ดูเลขบิลของลูกค้า", paperSeen: "เปิดดูใบสั่งยาของบิล", paperFilled: "เติมใบสั่งยาของบิล", paperPictureCame: "เครื่องขายส่งรูปใบสั่งยา", paperPictureSeen: "เปิดดูรูปใบสั่งยาของบิล"}

var (
	errOwnBillsOnly = problem.New(problem.Forbidden, "own_bills_only", "คุณดูได้เฉพาะบิลที่ตัวเองขาย จึงปิดรายการไม่ได้ ให้คนที่ดูได้ทุกบิลปิดแทน")
	errOwnClosings  = problem.New(problem.Forbidden, "own_bills_only", "คุณดูได้เฉพาะบิลที่ตัวเองขาย จึงดูรายการที่ปิดแล้วไม่ได้")
	errOwnBill      = problem.New(problem.Forbidden, "own_bill", "คุณมีส่วนในบิลนี้ คือขาย ใช้เครื่องอยู่ตอนขาย ให้ส่วนลด แก้ราคา เพิ่มสินค้าใหม่ ระบุประเภทยาของสินค้าใหม่ ยืนยันว่าของยังไม่หมดอายุ ยืนยันว่าเงินเข้า หรือคืนเงินตอนเน็ตหลุด ให้คนอื่นที่มีสิทธิ์ปิดรายการแทน")
	errNoEntry      = problem.New(problem.NotFound, "not_found", "ไม่พบรายการนี้ในคิวตรวจ")
	errEntryChanged = problem.New(problem.Conflict, "entry_changed", "รายการนี้มีของเพิ่มหลังจากที่คุณเปิดดู จึงยังไม่ได้ปิด โหลดคิวใหม่แล้วดูอีกครั้ง")
)

// seen is an entry with all that was in it when somebody saw it.
type seen struct {
	entry        string
	bill, things int64
}

var refs = regexp.MustCompile(`^([0-9a-f-]{1,36})\.([0-9]{1,18})\.([0-9]{1,18})$`)

func (s seen) String() string { return fmt.Sprintf("%s.%d.%d", s.entry, s.bill, s.things) }

func readRef(ref string) (s seen, ok bool) {
	part := refs.FindStringSubmatch(ref)
	if part == nil {
		return s, false
	}
	s.entry = part[1]
	s.bill, _ = strconv.ParseInt(part[2], 10, 64) // the pattern lets through only what fits
	s.things, _ = strconv.ParseInt(part[3], 10, 64)
	return s, true
}

// hiddenFrom is the reasons that somebody may not know of.
func hiddenFrom(seesCosts bool) []string {
	if seesCosts {
		return []string{}
	}
	return []string{BelowCost}
}

// closing is one of sale.queue_closing. Its reason may say something about costs, so only closed tells it, to who may see those.
type closing struct {
	saledb.QueueClosingsRow
	name *string // of who closed it
}

func (c *closing) answer() *saleapi.BillQueueClosing {
	if c == nil {
		return nil
	}
	return &saleapi.BillQueueClosing{At: c.CreatedAt.Time, By: c.name, IsByParty: c.IsByParty}
}

func readClosings(ctx context.Context, r db.Reader, ids ...int64) (map[int64]*closing, error) {
	rows, err := saledb.New(r).QueueClosings(ctx, saledb.QueueClosingsParams{Shop: r.Actor().Shop, Closings: ids})
	if err != nil {
		return nil, err
	}
	people := []int64{}
	for _, row := range rows {
		people = append(people, row.CreatedBy)
	}
	names, err := org.NamesHere(ctx, r, people)
	all := map[int64]*closing{}
	for _, row := range rows {
		one := &closing{QueueClosingsRow: row}
		if name, isKnown := names[row.CreatedBy]; isKnown {
			one.name = &name
		}
		all[row.ID] = one
	}
	return all, err
}

// partiesIn is who sold, gave the discount, set a price, approved something, added a product, said that goods had not expired or saw that money came in, as a text of a bill says. isAll: it says each of them. It is read here, as in glance.
func partiesIn(content []byte) (all []int64, isAll bool) {
	all, isAll = []int64{}, true
	add := func(sent json.RawMessage) {
		if id := whole(sent); id != nil {
			all = append(all, *id)
		} else {
			isAll = false
		}
	}
	isSaid := func(sent json.RawMessage) bool { return sent != nil && string(sent) != "null" }
	var bill, discount, inDate map[string]json.RawMessage
	var lines []map[string]json.RawMessage
	_ = json.Unmarshal(content, &bill) // then it has no seller either
	add(bill["seller"])
	if isSaid(bill["discount"]) {
		_ = json.Unmarshal(bill["discount"], &discount)
		add(discount["by"])
	}
	if isSaid(bill["inDate"]) {
		_ = json.Unmarshal(bill["inDate"], &inDate)
		add(inDate["by"])
	}
	if json.Unmarshal(bill["lines"], &lines) != nil {
		isAll = false // and the lines that can be read still count
	}
	for _, l := range lines {
		var from string
		_ = json.Unmarshal(l["from"], &from)
		if hasPrice := isSaid(l["override"]); hasPrice || isSaid(l["overrideBy"]) || from == fromOverride {
			add(l["overrideBy"])
			isAll = isAll && hasPrice // or somebody set one and it did not come
		}
	}
	var payments []map[string]json.RawMessage
	if isSaid(bill["payments"]) && json.Unmarshal(bill["payments"], &payments) != nil {
		isAll = false // as with the lines
	}
	for _, p := range payments {
		var method string
		if _ = json.Unmarshal(p["method"], &method); method != inCash { // see confirmer
			add(p["confirmedBy"])
		}
	}
	var approvals []map[string]json.RawMessage
	if isSaid(bill["approvals"]) && json.Unmarshal(bill["approvals"], &approvals) != nil {
		isAll = false
	}
	for _, a := range approvals {
		add(a["staff"])
	}
	var products []map[string]json.RawMessage
	if isSaid(bill["newProducts"]) && json.Unmarshal(bill["newProducts"], &products) != nil {
		isAll = false
	}
	for _, p := range products {
		add(p["by"])
		var drug map[string]json.RawMessage
		if isSaid(p["drug"]) && json.Unmarshal(p["drug"], &drug) != nil {
			isAll = false
		} else if drug != nil {
			add(drug["by"])
		}
	}
	slices.Sort(all)
	return slices.Compact(all), isAll
}

// mayClose: whether me, who has the right, may close what waits about a bill of these parties (docs/design/06-offline-printing.md
// section 2). isParty: only because nobody else could. onlyCosts: nothing else waits, so it has to be somebody who may see costs.
func mayClose(everyone map[int64]org.Caller, me int64, parties []int64, onlyCosts bool) (may, isParty bool) {
	if !slices.Contains(parties, me) {
		return true, false
	}
	for id, one := range everyone {
		if !slices.Contains(parties, id) && one.May(org.Refund) && !one.OwnBillsOnly && (!onlyCosts || one.May(org.ViewCost)) {
			return false, false
		}
	}
	return true, true
}

// CountToClose is how many entries wait that the person of r sees and may close, for the pending work.
func CountToClose(ctx context.Context, r db.Reader) (n int64, err error) {
	everyone, err := org.Everyone(ctx, r)
	me, shop := everyone[r.Actor().Staff], r.Actor().Shop
	if err != nil || !me.May(org.Refund) || me.OwnBillsOnly {
		return 0, err
	}
	rows, err := saledb.New(r).CountEntries(ctx, saledb.CountEntriesParams{Shop: shop, Costs: BelowCost, Hidden: hiddenFrom(me.May(org.ViewCost))})
	for _, row := range rows {
		if may, _ := mayClose(everyone, me.Staff, row.Parties, row.OnlyCosts); may {
			n += row.Entries
		}
	}
	return n, err
}

func (h handlers) CloseBillQueueEntry(ctx context.Context, r saleapi.CloseBillQueueEntryRequestObject) (saleapi.CloseBillQueueEntryResponseObject, error) {
	out, err := h.s.closeEntry(ctx, org.CallerOf(ctx).Actor, r.Body.Ref, r.Body.Reason)
	if err != nil {
		return nil, err
	}
	return saleapi.CloseBillQueueEntry200JSONResponse(*out), nil
}

// closeEntry closes what was in an entry when ref was given. What who may not see stays open, and no answer tells that it is there.
// Lines that only lacked stock stay open too when nothing but costs waits with them, as what they lacked still waits for a lot (BIL-01/S291).
// Locks: the caller, and then the entry. Whoever sends a bill waits for neither: what comes meanwhile is not among what is closed.
func (s *Service) closeEntry(ctx context.Context, who db.Actor, ref, typed string) (out *saleapi.BillQueueClosing, err error) {
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.Refund); err != nil {
			return err
		}
		everyone, err := org.Everyone(ctx, tx)
		if err != nil {
			return err
		}
		if everyone[who.Staff].OwnBillsOnly {
			return errOwnBillsOnly
		}
		reason, ok := org.Detail(&typed, 200)
		if !ok || reason == nil {
			return problem.Wrong(problem.Field{Name: "reason", Message: "ใส่เหตุผลที่ปิดรายการ ไม่เกิน 200 ตัวอักษร"})
		}
		saw, ok := readRef(ref)
		if !ok {
			return problem.Wrong(problem.Field{Name: "ref", Message: "ไม่รู้ว่าเป็นรายการใด โหลดคิวใหม่แล้วลองอีกครั้ง"})
		}
		q := saledb.New(tx)
		if err := q.LockEntry(ctx, saledb.LockEntryParams{Shop: who.Shop, Entry: saw.entry}); err != nil {
			return err
		}
		things, err := q.EntryThings(ctx, saledb.EntryThingsParams{Shop: who.Shop, Entry: saw.entry, Hidden: hiddenFrom(everyone[who.Staff].May(org.ViewCost))})
		if err != nil {
			return err
		} else if len(things) == 0 {
			return errNoEntry
		}
		now, closings, onlyCosts, isHere, open := seen{saw.entry, things[0].Bill, int64(len(things))}, []int64{}, true, false, saledb.AddClosedParams{}
		isShort := func(one saledb.EntryThingsRow) bool { return one.Why == string(stock.LacksStock) } // which alone is not in the queue, so nobody sees it there
		for _, one := range things {
			if closings = append(closings, one.Closing); one.Closing == 0 {
				onlyCosts, isHere = onlyCosts && (isShort(one) || one.Why == BelowCost), isHere || !isShort(one)
			}
		}
		for _, one := range things {
			if one.Closing == 0 && (!onlyCosts || !isShort(one)) {
				open.Checks, open.Others, open.Sents = append(open.Checks, one.CheckID), append(open.Others, one.OtherID), append(open.Sents, one.SentID)
			}
		}
		was, err := readClosings(ctx, tx, closings...)
		if err != nil {
			return err
		}
		for id, one := range was { // the same request again gets its answer, whatever came or was closed after it
			done, left, wasCosts := int64(0), int64(0), true
			for i, closing := range closings {
				if closing > 0 && closing <= id {
					done++
				} else if isShort(things[i]) {
					left++
				}
				wasCosts = wasCosts && (closing != id || things[i].Why == BelowCost)
			}
			if wasCosts {
				done += left // it was among what they saw, and stayed open
			}
			if one.CreatedBy == who.Staff && one.Reason == *reason && done == saw.things {
				out = one.answer()
				return nil
			}
		}
		if last := was[slices.Max(closings)]; !isHere && last != nil {
			by := "คนอื่น"
			if last.name != nil {
				by = *last.name
			}
			return problem.New(problem.Conflict, "entry_closed", "รายการนี้ถูกปิดไปแล้วโดย "+by)
		} else if !isHere {
			return errNoEntry
		}
		if now != saw {
			return errEntryChanged
		}
		texts, err := q.EntryParties(ctx, saledb.EntryPartiesParams{Shop: who.Shop, Bill: now.bill, Entry: saw.entry})
		if err != nil {
			return err
		}
		parties, isAll := []int64{}, true
		for _, one := range texts {
			parties, isAll = append(parties, one.Parties...), isAll && one.HasAllParties
		}
		may, isParty := mayClose(everyone, who.Staff, parties, onlyCosts)
		if !may {
			return errOwnBill
		}
		label := &isParty
		if !isParty && !isAll {
			label = nil // not known
		}
		if err := audit.Do(ctx, tx, queueClosed, ""); err != nil { // the closing has the reason
			return err
		}
		if open.Closing, err = q.AddClosing(ctx, saledb.AddClosingParams{Entry: saw.entry, Reason: *reason, IsByParty: label}); err != nil {
			return err
		}
		if err := q.AddClosed(ctx, open); err != nil {
			return err
		}
		is, err := readClosings(ctx, tx, open.Closing)
		if err != nil {
			return err
		}
		out = is[open.Closing].answer()
		return nil
	})
	return out, err
}

// closedPages is of the last closing before it.
var closedPages = regexp.MustCompile(`^[0-9]{1,18}$`)

// ListClosedBillQueue asks for the second right here, as the contract names only one.
func (h handlers) ListClosedBillQueue(ctx context.Context, r saleapi.ListClosedBillQueueRequestObject) (saleapi.ListClosedBillQueueResponseObject, error) {
	out, err := h.s.closed(ctx, viewerOf(ctx), r.Params)
	if err != nil {
		return nil, err
	}
	return saleapi.ListClosedBillQueue200JSONResponse(out), nil
}

// closed reads one page of what people closed in the shop of who, with what they typed. That may say something about costs, or about a bill of somebody else.
func (s *Service) closed(ctx context.Context, who viewer, p saleapi.ListClosedBillQueueParams) (out saleapi.BillQueueClosedPage, err error) {
	if !who.seesCosts {
		return out, org.ErrForbidden
	} else if who.onlyOwn {
		return out, errOwnClosings
	}
	ask := saledb.ListClosingsParams{Shop: who.Shop, Most: onPage + 1, MostRead: mostRead}
	if p.Party != nil {
		if !p.Party.Valid() {
			return out, problem.Wrong(problem.Field{Name: "party", Message: "กรองแบบนี้ไม่ได้"})
		}
		ask.Party = string(*p.Party)
	}
	if p.Page != nil {
		if !closedPages.MatchString(*p.Page) {
			return out, errBadPage
		}
		before, _ := strconv.ParseInt(*p.Page, 10, 64) // the pattern lets through only what fits
		ask.Before = &before
	}
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		rows, err := saledb.New(r).ListClosings(ctx, ask)
		if err != nil {
			return err
		}
		if len(rows) > onPage {
			rows = rows[:onPage]
			out.Next = new(strconv.FormatInt(rows[onPage-1].ID, 10))
		}
		people := make([]int64, len(rows))
		for i, row := range rows {
			people[i] = row.CreatedBy
		}
		names, err := org.NamesHere(ctx, r, people)
		out.Closings = make([]saleapi.BillQueueClosed, len(rows))
		for i, row := range rows {
			one := saleapi.BillQueueClosed{Id: row.ID, At: row.CreatedAt.Time, IsByParty: row.IsByParty, Reason: row.Reason, No: orNull(row.BillNo), Whys: row.Whys}
			if name, isKnown := names[row.CreatedBy]; isKnown {
				one.By = &name
			}
			if row.Bill > 0 {
				one.BillId = &row.Bill
			} else {
				var sent saleapi.BillQueueKept
				glance(row.Body, &sent)
				one.No = sent.No
			}
			out.Closings[i] = one
		}
		return err
	})
	return out, err
}
