// Package customer looks after who the customers of a legal entity are: a name, and a phone when it is known. All its shops
// share the files. For another legal entity there is no such file, and nothing tells it that there is one (ADR 0028).
//
// A name and a phone are in no log, no address of a request and no entry of the trace. What a file says about health is in health.go,
// and nobody can write or use it yet: a customer has to agree to that first (docs/design/04 section 5).
package customer

import (
	"context"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type Service struct {
	db    *db.DB
	bills Bills // as Counting says
}

func New(d *db.DB) *Service { return &Service{db: d} }

const (
	customerAdded   = "customer.added"
	customerChanged = "customer.changed"
	customerOpened  = "customer.opened"
)

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{customerAdded: "เพิ่มลูกค้า", customerChanged: "แก้ชื่อหรือเบอร์ของลูกค้า", customerOpened: "เปิดแฟ้มลูกค้า",
	customerFromTill: "เพิ่มลูกค้าที่เครื่องขาย คนเพิ่มตามที่เครื่องบอก", customerFromTillNoRight: "เพิ่มลูกค้าที่เครื่องขาย คนที่เครื่องบอกไม่มีสิทธิ์ดูลูกค้าตอนที่ส่งมา หรือไม่ทราบว่าใคร",
	customerMerged: "รวมแฟ้มลูกค้าซ้ำ", customerSplit: "แยกแฟ้มลูกค้าที่รวมไว้", customersDiffer: "ตอบว่าแฟ้มลูกค้าที่คล้ายกันเป็นคนละคน", differentWithdrawn: "ถอนคำตอบว่าแฟ้มลูกค้าเป็นคนละคน"}

const (
	longestName  = 200 // letters. The database has the same limits
	longestPhone = 100 // as it is typed
	onList       = 20
	onFile       = 50 // changes
	leastLetters = 2  // of one word
	endOfPhone   = 4  // digits on a list, and enough to search for. The whole phone is in the file
)

var (
	// errNoCustomer is also for a file of another legal entity: who asks cannot tell the two apart.
	errNoCustomer = problem.New(problem.NotFound, "customer_not_found", "ไม่พบแฟ้มลูกค้านี้")
	errKeyTaken   = problem.New(problem.Conflict, "customer_key_taken", "รหัสนี้มีแฟ้มอยู่แล้วและข้อมูลไม่ตรงกัน จึงไม่ได้บันทึก ค้นหาลูกค้าก่อน ถ้ายังไม่มีให้เพิ่มใหม่")
	errChanged    = problem.New(problem.Conflict, "changed", "มีคนแก้ข้อมูลนี้ไปก่อน โหลดใหม่แล้วแก้อีกครั้ง")

	onlyDigits = regexp.MustCompile(`^[0-9]+$`)
	wholePhone = regexp.MustCompile(`^[0-9]{9,15}$`)
	// 66 without a plus, or 0066, before all digits of a phone at a place or of a mobile one. And a mobile one that lacks its 0.
	withCountry = regexp.MustCompile(`^(?:00)?660?([2-57][0-9]{7}|[689][0-9]{8})$`)
	withoutZero = regexp.MustCompile(`^[689][0-9]{8}$`)
)

// digitsOf is a phone, or a part of one, without what people write between the digits. isAbroad: a plus and the number of a country before it that
// is not Thailand. Not ok: there is something else in it.
func digitsOf(typed string) (digits string, isAbroad, ok bool) {
	digits = strings.Map(func(r rune) rune {
		switch {
		case r >= '๐' && r <= '๙':
			return r - '๐' + '0'
		case strings.ContainsRune(" -–().", r):
			return -1
		}
		return r
	}, typed)
	if home, isThai := strings.CutPrefix(digits, "+66"); isThai {
		digits = "0" + strings.TrimLeft(home, "0")
	} else {
		digits, isAbroad = strings.CutPrefix(digits, "+")
	}
	return digits, isAbroad, onlyDigits.MatchString(digits)
}

// phoneOf is how a phone is kept, so that one phone of Thailand is always the same digits. What it cannot tell stays as it was typed.
// phoneOf in web/src/local/phone.ts is the same.
func phoneOf(digits string, isAbroad bool) string {
	if isAbroad {
		return digits
	}
	if thai := withCountry.FindStringSubmatch(digits); thai != nil {
		return "0" + thai[1]
	}
	if withoutZero.MatchString(digits) {
		return "0" + digits
	}
	return digits
}

// clean makes what was typed what is saved, and says everything that is wrong at once.
func clean(typedName string, typedPhone *string) (name string, phone *string, err error) {
	var wrong []problem.Field
	kept, ok := org.Detail(&typedName, longestName)
	if !ok || kept == nil {
		wrong = append(wrong, problem.Field{Name: "name", Message: "ใส่ชื่อลูกค้า ไม่เกิน 200 ตัวอักษร"})
	} else if _, _, isPhone := digitsOf(*kept); isPhone {
		wrong = append(wrong, problem.Field{Name: "name", Message: "ใส่ชื่อ ไม่ใช่เบอร์ เบอร์อยู่อีกช่อง"})
	}
	phone, ok = org.Detail(typedPhone, longestPhone)
	if phone != nil {
		digits, isAbroad, isPhone := digitsOf(*phone)
		*phone = phoneOf(digits, isAbroad)
		ok = isPhone && wholePhone.MatchString(*phone)
	}
	if !ok {
		wrong = append(wrong, problem.Field{Name: "phone", Message: "ใส่เบอร์เป็นตัวเลข 9 ถึง 15 หลัก หรือเว้นว่างถ้าไม่ทราบ"})
	}
	if len(wrong) > 0 {
		return "", nil, problem.Wrong(wrong...)
	}
	return *kept, phone, nil
}

func isLike(there customerdb.ReadCustomerRow, name string, phone *string) bool {
	return there.Name == name && (there.Phone == nil) == (phone == nil) && (phone == nil || *there.Phone == *phone)
}

// add gives the same answer when the same is sent again, because the first answer was lost. It never changes a file.
func (s *Service) add(ctx context.Context, who db.Actor, in customerapi.CustomerAdd) error {
	name, phone, err := clean(in.Name, in.Phone)
	if err != nil {
		return err
	}
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ViewCustomers); err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, customerAdded, ""); err != nil {
			return err
		}
		q, key := customerdb.New(tx), pgtype.UUID{Bytes: in.Key, Valid: true}
		_, err := q.AddCustomer(ctx, customerdb.AddCustomerParams{Key: key, Name: name, Phone: phone, Device: who.Device, By: &who.Staff})
		if !db.NoRow(err) {
			return err
		}
		there, err := q.ReadCustomer(ctx, key)
		if err == nil && !isLike(there, name, phone) {
			return errKeyTaken
		}
		return err
	})
}

// change saves what the form shows. PostgreSQL keeps what was there.
func (s *Service) change(ctx context.Context, who db.Actor, key pgtype.UUID, in customerapi.CustomerChange) error {
	name, phone, err := clean(in.Name, in.Phone)
	if err != nil {
		return err
	}
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ViewCustomers); err != nil {
			return err
		}
		q := customerdb.New(tx)
		if err := q.LockCustomers(ctx, []pgtype.UUID{key}); err != nil {
			return err
		}
		now, err := q.ReadCustomer(ctx, key)
		if err == nil && phone != nil && now.Phone != nil {
			typed, _ := org.Detail(in.Phone, longestPhone)
			if digits, _, _ := digitsOf(*typed); digits == *now.Phone {
				phone = now.Phone // as the file shows it: one of another country has no plus there
			}
		}
		switch {
		case db.NoRow(err):
			return errNoCustomer
		case err != nil:
			return err
		case now.IntoKey.Valid: // the form shows this file, and not the one that it counts as
			return mergedInto{errMerged, now.IntoKey.Bytes}
		case isLike(now, name, phone): // also sent again, because the first answer was lost
			return nil
		case in.Version != now.Version:
			return errChanged
		}
		if err := audit.Do(ctx, tx, customerChanged, ""); err != nil {
			return err
		}
		return q.SaveCustomer(ctx, customerdb.SaveCustomerParams{ID: now.ID, Name: name, Phone: phone, By: who.Staff})
	})
}

func (s *Service) find(ctx context.Context, who db.Actor, typed string) (out customerapi.CustomersFound, err error) {
	ask := customerdb.FindCustomersParams{Phones: []string{}, Words: []string{}, Most: onList + 1}
	q, ok := org.Detail(&typed, 100)
	if !ok || q == nil {
		q = new("")
	}
	switch digits, isAbroad, isPhone := digitsOf(*q); {
	case !isPhone:
		ask.Words = strings.Fields(*q)
		ok = slices.ContainsFunc(ask.Words, func(word string) bool { return utf8.RuneCountInString(word) >= leastLetters })
	case len(digits) == endOfPhone:
		ask.Ending = digits
	default: // also as it was typed: a phone of another country may be kept like that
		ask.Phones = []string{digits, phoneOf(digits, isAbroad)}
		ok = wholePhone.MatchString(digits)
	}
	if !ok {
		return out, problem.Wrong(problem.Field{Name: "q", Message: "พิมพ์ชื่อที่มีคำยาวอย่างน้อย 2 ตัวอักษร เบอร์ให้ครบ หรือ 4 ตัวท้ายของเบอร์ ไม่เกิน 100 ตัวอักษร"})
	}
	var rows []customerdb.FindCustomersRow
	if err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) (err error) {
		if err := org.StillMay(ctx, r, org.ViewCustomers); err != nil {
			return err
		}
		rows, err = customerdb.New(r).FindCustomers(ctx, ask)
		return err
	}); err != nil {
		return out, err
	}
	out = customerapi.CustomersFound{Customers: []customerapi.CustomerInList{}, IsMore: len(rows) > onList}
	for _, row := range rows[:min(len(rows), onList)] {
		if row.Phone != nil {
			*row.Phone = (*row.Phone)[len(*row.Phone)-endOfPhone:]
		}
		one := customerapi.CustomerInList{Key: row.Key.Bytes, Name: row.Name, PhoneEnd: row.Phone}
		if row.FoundMerged {
			one.FoundAs = &row.FoundName
		}
		if len(row.MergedKeys) > 0 {
			keys := make([]uuid.UUID, len(row.MergedKeys))
			for i, key := range row.MergedKeys {
				keys[i] = key.Bytes
			}
			one.MergedKeys = &keys
		}
		out.Customers = append(out.Customers, one)
	}
	return out, nil
}

// open is a command: who looked at which file is saved first, or nobody sees it.
func (s *Service) open(ctx context.Context, who db.Actor, key pgtype.UUID) (out customerapi.Customer, err error) {
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ViewCustomers); err != nil {
			return err
		}
		row, isMerged, err := readMain(ctx, tx, key)
		if db.NoRow(err) {
			return errNoCustomer
		} else if err != nil {
			return err
		}
		var merged []int64
		if out, merged, err = fileOf(ctx, tx, row); err != nil {
			return err
		}
		out.IsMerged = isMerged
		return filesInTrace(ctx, tx, customerOpened, append([]int64{row.ID}, merged...)...)
	})
	if err != nil {
		return customerapi.Customer{}, err
	}
	for i, m := range out.Merged { // each shop is read on its own, so not in there
		if out.Merged[i].MainBills, err = s.bills(ctx, who, pgtype.UUID{Bytes: out.Key, Valid: true}, m.MergedAt); err != nil {
			return customerapi.Customer{}, err
		}
	}
	return out, nil
}

// InShort is who a customer is: what a till keeps to find one without the server. Nothing about health may be added here (docs/design/06 section 2).
type InShort struct {
	Key   pgtype.UUID
	Name  string
	Phone *string
	Files []InShort // those that were merged into this one, to find it by them
}

// Came is when a customer was last in the shop.
type Came struct {
	Key pgtype.UUID
	At  pgtype.Timestamptz
}

// ForDevice gives those of came that have a file here, and who was added in the shop of r since then, each once by the main file. When there are more than most, those who were here last.
func ForDevice(ctx context.Context, r db.Reader, came []Came, since time.Time, most int32) ([]InShort, error) {
	ask := customerdb.CustomersForDeviceParams{Shop: r.Actor().Shop, Keys: make([]pgtype.UUID, len(came)), Times: make([]pgtype.Timestamptz, len(came)), Since: pgtype.Timestamptz{Time: since, Valid: true}, Most: most}
	for i, one := range came {
		ask.Keys[i], ask.Times[i] = one.Key, one.At
	}
	rows, err := customerdb.New(r).CustomersForDevice(ctx, ask)
	all := make([]InShort, 0, len(rows))
	for _, row := range rows {
		one := InShort{Key: row.Key, Name: row.Name, Phone: row.Phone}
		if last := len(all) - 1; row.IsMerged { // after its main one
			all[last].Files = append(all[last].Files, one)
		} else {
			all = append(all, one)
		}
	}
	return all, err
}

// fileOf is the file with what was in it before, those that were merged into it, also their numbers, and the names of who did that.
func fileOf(ctx context.Context, r db.Reader, row customerdb.ReadCustomerRow) (out customerapi.Customer, ids []int64, err error) {
	before, err := customerdb.New(r).ReadChanges(ctx, customerdb.ReadChangesParams{ID: row.ID, Most: onFile + 1})
	if err != nil {
		return out, nil, err
	}
	merged, err := customerdb.New(r).ListMerged(ctx, row.ID)
	if err != nil {
		return out, nil, err
	}
	nameOf := naming(ctx, r, &err)
	out = customerapi.Customer{Key: row.Key.Bytes, Version: row.Version, Name: row.Name, Phone: row.Phone, AddedAt: row.CreatedAt.Time, AddedBy: nameOf(row.CreatedBy), AddedBySaid: nameOf(row.SaidBy), IsFromTill: row.CreatedBy == nil,
		Changes: []customerapi.CustomerBefore{}, HasOlderChanges: len(before) > onFile}
	if row.SaidAt.Valid {
		out.AddedAtSaid = &row.SaidAt.Time
	}
	for _, one := range before[:min(len(before), onFile)] {
		out.Changes = append(out.Changes, customerapi.CustomerBefore{Name: one.Name, Phone: one.Phone, ChangedAt: one.CreatedAt.Time, ChangedBy: nameOf(one.CreatedBy)})
	}
	for _, m := range merged {
		ids = append(ids, m.CustomerID)
		out.Merged = append(out.Merged, customerapi.MergedCustomer{MergeId: m.ID, Key: m.Key.Bytes, Name: m.Name, Phone: m.Phone, MergedAt: m.CreatedAt.Time, MergedBy: nameOf(&m.CreatedBy), MainChanged: m.MainChanged})
	}
	return out, ids, err
}

// naming gives the name of who has this number, and reads each once. What goes wrong is in err.
func naming(ctx context.Context, r db.Reader, err *error) func(staff *int64) *string {
	names := map[int64]*string{}
	return func(staff *int64) *string {
		if staff == nil {
			return nil
		}
		if _, known := names[*staff]; !known && *err == nil {
			names[*staff], *err = org.NameOf(ctx, r, *staff)
		}
		return names[*staff]
	}
}
