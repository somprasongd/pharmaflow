// Package customer looks after who the customers of a legal entity are: a name, and a phone when it is known. All its shops
// share the files. For another legal entity there is no such file, and nothing tells it that there is one (ADR 0028).
//
// A name and a phone are in no log, no address of a request and no entry of the trace. Nothing about health is here yet: a
// customer has to agree to that first (docs/design/04 section 5).
package customer

import (
	"context"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type Service struct{ db *db.DB }

func New(d *db.DB) *Service { return &Service{d} }

const (
	customerAdded  = "customer.added"
	customerOpened = "customer.opened"
)

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{customerAdded: "เพิ่มลูกค้า", customerOpened: "เปิดแฟ้มลูกค้า"}

const (
	longestName  = 200 // letters. The database has the same limits
	onList       = 20
	leastLetters = 2
	leastDigits  = 4
	endOfPhone   = 4 // digits on a list. The whole phone is in the file
)

var (
	// errNoCustomer is also for a file of another legal entity: who asks cannot tell the two apart.
	errNoCustomer = problem.New(problem.NotFound, "customer_not_found", "ไม่พบแฟ้มลูกค้านี้")
	errKeyTaken   = problem.New(problem.Conflict, "customer_key_taken", "รหัสนี้มีแฟ้มอยู่แล้วและข้อมูลไม่ตรงกัน จึงไม่ได้บันทึก ค้นหาลูกค้าก่อน ถ้ายังไม่มีให้เพิ่มใหม่")

	onlyDigits = regexp.MustCompile(`^[0-9]+$`)
	wholePhone = regexp.MustCompile(`^[0-9]{9,15}$`)
)

// digitsOf is a phone, or a part of one, without what people write between the digits. Not ok: there is something else in it.
func digitsOf(typed string) (digits string, ok bool) {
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
		digits = "0" + strings.TrimLeft(home, "0") // one phone is always the same digits
	}
	digits = strings.TrimPrefix(digits, "+")
	return digits, onlyDigits.MatchString(digits)
}

// add gives the same answer when the same is sent again, because the first answer was lost. It never changes a file.
func (s *Service) add(ctx context.Context, who db.Actor, in customerapi.CustomerAdd) error {
	var wrong []problem.Field
	name, ok := org.Detail(&in.Name, longestName)
	if !ok || name == nil {
		wrong = append(wrong, problem.Field{Name: "name", Message: "ใส่ชื่อลูกค้า ไม่เกิน 200 ตัวอักษร"})
	} else if _, isPhone := digitsOf(*name); isPhone {
		wrong = append(wrong, problem.Field{Name: "name", Message: "ใส่ชื่อ ไม่ใช่เบอร์ เบอร์อยู่อีกช่อง"})
	}
	phone, ok := org.Detail(in.Phone, 100)
	if phone != nil {
		*phone, ok = digitsOf(*phone)
		ok = ok && wholePhone.MatchString(*phone)
	}
	if !ok {
		wrong = append(wrong, problem.Field{Name: "phone", Message: "ใส่เบอร์เป็นตัวเลข 9 ถึง 15 หลัก หรือเว้นว่างถ้าไม่ทราบ"})
	}
	if len(wrong) > 0 {
		return problem.Wrong(wrong...)
	}
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ViewCustomers); err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, customerAdded, ""); err != nil {
			return err
		}
		q, key := customerdb.New(tx), pgtype.UUID{Bytes: in.Key, Valid: true}
		_, err := q.AddCustomer(ctx, customerdb.AddCustomerParams{Key: key, Name: *name, Phone: phone, Device: who.Device, By: who.Staff})
		if !db.NoRow(err) {
			return err
		}
		there, err := q.ReadCustomer(ctx, key)
		if err == nil && (there.Name != *name || (there.Phone == nil) != (phone == nil) || phone != nil && *there.Phone != *phone) {
			return errKeyTaken
		}
		return err
	})
}

func (s *Service) find(ctx context.Context, who db.Actor, typed string) (out customerapi.CustomersFound, err error) {
	ask := customerdb.FindCustomersParams{Words: []string{}, Most: onList + 1}
	q, ok := org.Detail(&typed, 100)
	if !ok || q == nil {
		q = new("")
	}
	digits, isPhone := digitsOf(*q)
	if isPhone {
		ask.Digits = digits
	} else {
		ask.Words = strings.Fields(*q)
	}
	if isPhone && len(digits) < leastDigits || !isPhone && utf8.RuneCountInString(strings.Join(ask.Words, "")) < leastLetters {
		return out, problem.Wrong(problem.Field{Name: "q", Message: "พิมพ์ชื่ออย่างน้อย 2 ตัวอักษร หรือเบอร์อย่างน้อย 4 หลัก ไม่เกิน 100 ตัวอักษร"})
	}
	var rows []customerdb.FindCustomersRow
	if err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) (err error) {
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
		out.Customers = append(out.Customers, customerapi.CustomerInList{Key: row.Key.Bytes, Name: row.Name, PhoneEnd: row.Phone})
	}
	return out, nil
}

// open is a command: who looked at which file is saved first, or nobody sees it.
func (s *Service) open(ctx context.Context, who db.Actor, key pgtype.UUID) (out customerapi.Customer, err error) {
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		row, err := customerdb.New(tx).ReadCustomer(ctx, key)
		if db.NoRow(err) {
			return errNoCustomer
		} else if err != nil {
			return err
		}
		by, err := org.NameOf(ctx, tx, row.CreatedBy)
		if err != nil {
			return err
		}
		out = customerapi.Customer{Key: key.Bytes, Name: row.Name, Phone: row.Phone, AddedAt: row.CreatedAt.Time, AddedBy: by}
		return audit.Event(ctx, tx, customerOpened, "", audit.Row{Table: "customer.customer", ID: row.ID})
	})
	if err != nil {
		return customerapi.Customer{}, err
	}
	return out, nil
}

// FileOf gives the number of the file with this key, for the trace of another module. 0: this legal entity has none, and nothing tells whether another one has.
func FileOf(ctx context.Context, r db.Reader, key pgtype.UUID) (int64, error) {
	row, err := customerdb.New(r).ReadCustomer(ctx, key)
	if db.NoRow(err) {
		return 0, nil
	}
	return row.ID, err
}
