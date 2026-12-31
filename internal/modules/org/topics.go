package org

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Topic is something that nobody has confirmed a shop may do (ADR 0022). It is closed until somebody of the shop opens it.
type Topic string

// A new one also goes into the check shop_option_known, with a migration.
const (
	DrugItemDiscount Topic = "drug_item_discount"
	DrugBulkPrice    Topic = "drug_bulk_price"
	DrugBillDiscount Topic = "drug_bill_discount"
	SellTramadol     Topic = "sell_tramadol"
)

func (t Topic) action() string { return "unconfirmed." + string(t) + "_changed" }

type topic struct {
	key                   Topic
	clinical              bool // a pharmacist opens it with their PIN. Otherwise somebody with enableUnverified, an owner
	title, closed         string
	careful, unknown, ask string // with sources the warning
	sources               []orgapi.UnconfirmedSource
}

var advertising = []orgapi.UnconfirmedSource{{Name: "พ.ร.บ.ยา พ.ศ. 2510 ฉบับรวมแก้ไข หมวดโฆษณา", Url: "https://drug.fda.moph.go.th/drug-act/drug-act-2510/"}}

// topics are all that this version has. The texts say what docs/design/02-flows-rules.md section 12 and
// docs/design/04-legal.md say, and nothing else: change those first. None may say that something is legal.
var topics = []topic{
	{DrugItemDiscount, false, "ลดราคายาทีละรายการ", "ช่องส่วนลดของยาปิด แก้ราคาต่ำกว่าปกติไม่ได้",
		"ประกาศส่วนลดคู่กับชื่อยาต้องได้รับอนุมัติก่อน ยาอันตรายและยาควบคุมพิเศษโฆษณาต่อคนทั่วไปไม่ได้",
		"ส่วนลดเป็นเงินที่ไม่ประกาศ ทำได้หรือไม่ · ไม่พบข้อห้าม และไม่พบหน่วยงานยืนยันว่าทำได้", "สสจ.", advertising},
	{DrugBulkPrice, false, "ราคาซื้อมากใช้กับยา", "ยาคิดราคาปกติทุกคน",
		"ประกาศส่วนลดคู่กับชื่อยาต้องได้รับอนุมัติก่อน ยาอันตรายและยาควบคุมพิเศษโฆษณาต่อคนทั่วไปไม่ได้ · ของแถมจากการซื้อยาห้ามตามมาตรา 90 เปิดเรื่องนี้แล้วก็ยังแถมไม่ได้",
		"ราคาซื้อมากของยา ทำได้หรือไม่ · ไม่พบข้อห้าม และไม่พบหน่วยงานยืนยันว่าทำได้", "สสจ.", advertising},
	{DrugBillDiscount, false, "ส่วนลดท้ายบิลรวมค่ายา", "ลดเฉพาะของที่ไม่ใช่ยา",
		"ส่วนลดท้ายบิลเฉลี่ยลงทุกบรรทัดตามมูลค่า ยาในบิลจึงถูกลดราคาด้วย · ประกาศส่วนลดคู่กับชื่อยาต้องได้รับอนุมัติก่อน ยาอันตรายและยาควบคุมพิเศษโฆษณาต่อคนทั่วไปไม่ได้",
		"ส่วนลดเป็นเงินที่ไม่ประกาศ ทำได้หรือไม่ · ไม่พบข้อห้าม และไม่พบหน่วยงานยืนยันว่าทำได้", "สสจ.", advertising},
	{SellTramadol, true, "ร้านนี้ขายทรามาดอล", "กั้นทุกสูตร",
		"ต้องแจ้งข้อมูลการขายทุกครั้งผ่าน Track and Trace อย่างน้อยทุก 7 วัน และยืนยัน ขย.13 ในระบบทุก 4 เดือน ภายใน 30 วันหลังจบรอบ · รายการขายต้องมีเลขบัตรประชาชนหรือ Passport · ปิดการขายแล้ว รายการเก่าและของที่เหลือยังต้องแจ้งจนครบ",
		"ต้องกด ขย.13 ทุกครั้งที่อัปโหลดหรือเฉพาะรอบ 4 เดือน · Zero Report ส่งบ่อยแค่ไหน · รหัสของการปรับยอดจากตรวจนับ · วิธีแก้รายการที่ส่งแล้ว · ราคาที่ต้องใส่ตอนทำลายและคืน · \"ครั้งการรักษา\" ยาวกี่วัน · ต้องเก็บเลขบัตรผู้ซื้อนานเท่าไร และแจ้งผู้ซื้ออย่างไร · โอนทรามาดอลระหว่างสาขาของผู้รับอนุญาตรายเดียวกันทำได้หรือไม่ และแจ้ง Track and Trace เป็นรายการใด · เพดาน 20 เม็ดอยู่ในข้อย่อยของยาอันตราย ไม่ชัดว่าใช้กับสูตรเดี่ยวตามใบสั่งหรือไม่",
		"อย. และ สสจ.", []orgapi.UnconfirmedSource{
			{Name: "หลักเกณฑ์การขายทรามาดอล ลง 15 ก.ย. 2568", Url: "https://drug.fda.moph.go.th/media.php?id=808868153181478912&name=fda15092025.pdf"},
			{Name: "หลักเกณฑ์การขายทรามาดอล ฉบับที่ 2 ลง 20 ต.ค. 2568", Url: "https://drug.fda.moph.go.th/media.php?id=823366926897127424&name=FDA-tramadol2.pdf"},
			{Name: "คู่มือร้านขายปลีก V2 ของ Track and Trace", Url: "https://drug.fda.moph.go.th/media.php?id=909648279275446272"}}},
}

var (
	errAnsweredNo    = problem.New(problem.Conflict, "answered_no", "คำตอบล่าสุดของเรื่องนี้คือทำไม่ได้ เปิดได้เมื่อบันทึกคำตอบใหม่ว่าทำได้หรือมีเงื่อนไข")
	errAlreadyOpen   = problem.New(problem.Conflict, "already_open", "มีคนเปิดเรื่องนี้ไว้แล้ว ถ้าจะเปลี่ยนเหตุผลให้ปิดก่อนแล้วเปิดใหม่")
	errNewerAnswer   = problem.New(problem.Conflict, "newer_answer", "มีคำตอบที่ใหม่กว่าแล้ว ตรวจวันที่ได้คำตอบ")
	errNotPharmacist = problem.New(problem.Forbidden, "not_pharmacist", "คนนี้ไม่มีสิทธิ์เปิดเรื่องนี้ ต้องเป็นเภสัชกรของสาขานี้ที่มีเลขใบประกอบวิชาชีพ")
)

const closedByAnswer = "ได้คำตอบว่าทำไม่ได้"

// What an answer may be, with the Thai for the page of the trace. A conditional one closes nothing.
const can, conditional, cannot = "can", "conditional", "cannot"

var answerNames = map[string]string{can: "ทำได้", conditional: "มีเงื่อนไข", cannot: "ทำไม่ได้"}

// IsOpen is for a module that is about to do what the topic is about, in the shop of the transaction. It is false for
// a topic that nobody opened or knows, and when it cannot be read: then with the error.
func IsOpen(ctx context.Context, r db.Reader, key Topic) (bool, error) {
	if _, err := topicOf(key); err != nil {
		return false, nil
	}
	open, err := orgdb.New(r).TopicIsOpen(ctx, string(key))
	return err == nil && open, err
}

// OpenTopics is IsOpen for all of them at once.
func OpenTopics(ctx context.Context, r db.Reader) (map[Topic]bool, error) {
	keys, err := orgdb.New(r).OpenTopics(ctx)
	open := map[Topic]bool{}
	for _, key := range keys {
		_, unknown := topicOf(Topic(key))
		open[Topic(key)] = unknown == nil
	}
	return open, err
}

func topicOf(key Topic) (topic, error) {
	i := slices.IndexFunc(topics, func(t topic) bool { return t.key == key })
	if i < 0 {
		return topic{}, problem.Wrong(problem.Field{Name: "key", Message: "โปรแกรมรุ่นนี้ไม่มีเรื่องนี้"})
	}
	return topics[i], nil
}

// topicState is a topic in one shop, with its answers and their files, the last one first.
type topicState struct {
	orgdb.ReadTopicsRow
	answers []orgapi.UnconfirmedAnswered
}

// readTopics are in the order of the list.
func readTopics(ctx context.Context, r db.Reader) ([]topicState, error) {
	keys := make([]string, len(topics))
	for i, one := range topics {
		keys[i] = string(one.key)
	}
	q := orgdb.New(r)
	all, err := q.ReadTopics(ctx, keys)
	if err != nil {
		return nil, err
	}
	answers, err := q.ReadAnswers(ctx, keys)
	if err != nil {
		return nil, err
	}
	attached, err := q.ReadAnswerFiles(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]topicState, len(all))
	for i, now := range all {
		out[i] = topicState{now, []orgapi.UnconfirmedAnswered{}}
		for _, a := range answers {
			if a.Key != now.Key {
				continue
			}
			with := []orgapi.UnconfirmedFile{}
			for _, f := range attached {
				if f.AnswerID == a.ID {
					with = append(with, orgapi.UnconfirmedFile{Id: f.FileID, Reason: (*orgapi.UnconfirmedFileReason)(orNil(f.Reason)), AttachedBy: f.AttachedBy, AttachedAt: f.CreatedAt.Time})
				}
			}
			out[i].answers = append(out[i].answers, orgapi.UnconfirmedAnswered{Id: a.ID, Files: with, Answer: orgapi.UnconfirmedAnswerKind(a.Answer), Condition: orNil(a.Condition), LetterNo: orNil(a.LetterNo),
				AnsweredBy: a.AnsweredBy, AnsweredOn: a.AnsweredOn, Message: a.Message, SavedBy: a.SavedBy, SavedAt: a.CreatedAt.Time})
		}
	}
	return out, nil
}

// CountUnconfirmed is how many topics the shop of the transaction has opened and nobody has confirmed, for the list of
// pending work. It only shows that: no rule of the program may ask it. Without those of CountUnconfirmedClinical.
func CountUnconfirmed(ctx context.Context, r db.Reader) (int64, error) {
	return countUnconfirmed(ctx, r, false)
}

// CountUnconfirmedClinical is the same for those whose answer a pharmacist saves, with their PIN on the screen of who
// manages the shop. So other rights are needed for them: see decide.
func CountUnconfirmedClinical(ctx context.Context, r db.Reader) (int64, error) {
	return countUnconfirmed(ctx, r, true)
}

func countUnconfirmed(ctx context.Context, r db.Reader, clinical bool) (n int64, err error) {
	all, err := readTopics(ctx, r)
	for i, now := range all {
		if confirmed, _ := confirms(now.answers); now.Enabled && !confirmed && topics[i].clinical == clinical {
			n++
		}
	}
	return n, err
}

// approver is a pharmacist who enters their PIN on the device of somebody else.
type approver struct {
	staff int64
	pin   string
}

// decide runs do as whoever may open the topic: the caller, or the pharmacist whose PIN is right. The caller has
// ManageShop in both cases, because the page of the settings is theirs. Do refuses before it writes, or not at all.
func (s *Service) decide(ctx context.Context, at Session, about topic, by *approver, do func(ctx context.Context, tx *db.Tx) error) error {
	switch {
	case !about.clinical && by != nil:
		return badPIN("pharmacist", "เรื่องนี้ไม่ต้องใช้ PIN เภสัชกร")
	case !about.clinical:
		return s.db.Write(ctx, at.Actor, func(ctx context.Context, tx *db.Tx) error {
			if err := LockRights(ctx, tx, ManageShop, enableUnverified); err != nil {
				return err
			}
			return do(ctx, tx)
		})
	case by == nil:
		return badPIN("pharmacist", "เรื่องนี้ต้องให้เภสัชกรของสาขาใส่ PIN")
	case !pinForm.MatchString(by.pin):
		return badPIN("pharmacist.pin", msgPINForm)
	}
	caller := at.Staff
	at.Staff = by.staff
	var refusal error
	err := s.try(ctx, at, byApprove, by.pin, nil, func(ctx context.Context, tx *db.Tx, _ int64) error {
		refusal = nil
		err := LockRights(ctx, tx, enableClinical)
		if errors.Is(err, ErrForbidden) {
			err = errNotPharmacist
		}
		if err == nil {
			_, err = readAuthority(ctx, orgdb.New(tx), caller)
		}
		if err == nil {
			err = do(ctx, tx)
		}
		if _, ok := errors.AsType[*problem.Problem](err); ok { // the PIN was right, and that has to stay written down
			refusal, err = err, nil
		}
		return err
	}, caller)
	if err != nil {
		return err
	}
	return refusal
}

// sayWhoseScreen writes down who unlocked the device when a pharmacist entered their PIN on the screen of somebody else.
func sayWhoseScreen(ctx context.Context, tx *db.Tx, holder int64) error {
	if holder == tx.Actor().Staff {
		return nil
	}
	return audit.Event(ctx, tx, onScreenOf, "", audit.Row{Table: "org.staff", ID: holder})
}

// lockTopic reads one topic of this shop, after everybody else who changes one.
func lockTopic(ctx context.Context, q *orgdb.Queries, key Topic) (now orgdb.ReadTopicsRow, err error) {
	if err := q.LockShop(ctx); err != nil { // there may be no row of the topic to lock
		return now, err
	}
	all, err := q.ReadTopics(ctx, []string{string(key)})
	if err != nil {
		return now, err
	}
	return all[0], nil
}

func (s *Service) openTopic(ctx context.Context, at Session, key Topic, reason string, version int32, by *approver) error {
	about, err := topicOf(key)
	if err != nil {
		return err
	}
	if reason = plain(reason); !readable(reason, 200) {
		return errReason
	}
	return s.decide(ctx, at, about, by, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		now, err := lockTopic(ctx, q, key)
		switch {
		case err != nil:
			return err
		case now.Answer == cannot:
			return errAnsweredNo
		case now.Enabled && now.Reason == reason && now.SwitchedByID == tx.Actor().Staff: // sent again, because the first answer was lost
			return nil
		case now.Version != version:
			return errDetailsChanged
		case now.Enabled: // who opened it first, when and why stays
			return errAlreadyOpen
		}
		if err := audit.Do(ctx, tx, key.action(), reason); err != nil {
			return err
		}
		if err := q.SwitchTopic(ctx, orgdb.SwitchTopicParams{Key: string(key), Enabled: true, Reason: reason, By: tx.Actor().Staff}); err != nil {
			return err
		}
		return sayWhoseScreen(ctx, tx, at.Staff)
	})
}

// closeTopic takes no PIN, no reason and no version: whoever manages the shop can always go back to what is safe.
func (s *Service) closeTopic(ctx context.Context, at Session, key Topic) error {
	if _, err := topicOf(key); err != nil {
		return err
	}
	return s.db.Write(ctx, at.Actor, func(ctx context.Context, tx *db.Tx) error {
		if err := LockRights(ctx, tx, ManageShop); err != nil {
			return err
		}
		q := orgdb.New(tx)
		if now, err := lockTopic(ctx, q, key); err != nil || !now.Enabled {
			return err
		}
		if err := audit.Do(ctx, tx, key.action(), ""); err != nil {
			return err
		}
		return q.SwitchTopic(ctx, orgdb.SwitchTopicParams{Key: string(key), Enabled: false, By: at.Staff})
	})
}

// topicAnswer is what somebody outside told the shop.
type topicAnswer struct {
	answer              string // can, conditional or cannot
	condition, letterNo string // "": none
	by, on, message     string // on: 2026-12-31
}

func (s *Service) answerTopic(ctx context.Context, at Session, key Topic, a topicAnswer, condition, letterNo *string, version int32, by *approver) error {
	about, err := topicOf(key)
	if err != nil {
		return err
	}
	var wrong []problem.Field
	if answerNames[a.answer] == "" {
		wrong = append(wrong, problem.Field{Name: "answer", Message: "เลือกทำได้ มีเงื่อนไข หรือทำไม่ได้"})
	}
	if clean, ok := Detail(condition, 1000); !ok || (clean != nil) != (a.answer == conditional) {
		wrong = append(wrong, problem.Field{Name: "condition", Message: "เขียนเงื่อนไขเมื่อคำตอบคือมีเงื่อนไขเท่านั้น ไม่เกิน 1,000 ตัวอักษร"})
	} else if clean != nil {
		a.condition = *clean
	}
	if clean, ok := Detail(letterNo, 100); !ok {
		wrong = append(wrong, problem.Field{Name: "letterNo", Message: "ใส่เลขที่หนังสือ ไม่เกิน 100 ตัวอักษร หรือเว้นว่างถ้าไม่ทราบ"})
	} else if clean != nil {
		a.letterNo = *clean
	}
	if a.by = plain(a.by); !readable(a.by, 100) {
		wrong = append(wrong, problem.Field{Name: "answeredBy", Message: "ใส่ว่าใครตอบ ไม่เกิน 100 ตัวอักษร"})
	}
	if a.message = plain(a.message); !readable(a.message, 1000) {
		wrong = append(wrong, problem.Field{Name: "message", Message: "ใส่ข้อความของคำตอบ ไม่เกิน 1,000 ตัวอักษร"})
	}
	badDay := problem.Field{Name: "answeredOn", Message: "ใส่วันที่ได้คำตอบ ไม่เกินวันนี้"}
	if day, err := time.Parse(time.DateOnly, a.on); err != nil || day.Year() < 1900 {
		wrong = append(wrong, badDay)
	}
	if len(wrong) > 0 {
		return problem.Wrong(wrong...)
	}
	return s.decide(ctx, at, about, by, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		now, err := lockTopic(ctx, q, key)
		if err != nil {
			return err
		}
		if a.on > now.Today {
			return problem.Wrong(badDay)
		}
		before, err := q.ReadAnswers(ctx, []string{string(key)})
		if err != nil {
			return err
		}
		me := tx.Actor().Staff
		if len(before) > 0 && before[0].SavedByID == me && a == (topicAnswer{before[0].Answer, before[0].Condition, before[0].LetterNo, before[0].AnsweredBy, before[0].AnsweredOn, before[0].Message}) {
			return nil // sent again, because the first answer was lost
		}
		// Like closing, an answer that it may not be done counts from an old page too, unless that is what holds already.
		if now.Version != version && (a.answer != cannot || now.Answer == cannot) {
			return errDetailsChanged
		}
		if len(before) > 0 && a.on < before[0].AnsweredOn {
			return errNewerAnswer
		}
		closes := now.Enabled && a.answer == cannot
		reason := ""
		if closes {
			reason = closedByAnswer
		}
		if err := audit.Do(ctx, tx, key.action(), reason); err != nil {
			return err
		}
		if closes {
			if err := q.SwitchTopic(ctx, orgdb.SwitchTopicParams{Key: string(key), Enabled: false, Reason: reason, By: me}); err != nil {
				return err
			}
		}
		option, err := q.AnswerTopic(ctx, orgdb.AnswerTopicParams{Key: string(key), Answer: a.answer, By: me})
		if err != nil {
			return err
		}
		if err := q.AddAnswer(ctx, orgdb.AddAnswerParams{Option: option, Answer: a.answer, Condition: a.condition, LetterNo: a.letterNo, AnsweredBy: a.by, AnsweredOn: a.on, Message: a.message, By: me}); err != nil {
			return err
		}
		return sayWhoseScreen(ctx, tx, at.Staff)
	})
}
