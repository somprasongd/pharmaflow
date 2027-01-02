package sale

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// paperFilled is as paperSeen: it does not name what was filled in.
const paperFilled = "bill.paper_filled"

var (
	errFilled   = problem.New(problem.Conflict, "prescription_filled", "มีคนเติมใบสั่งยานี้หลังจากที่คุณเปิดดู จึงยังไม่ได้บันทึก โหลดใหม่แล้วดูอีกครั้ง")
	errHasField = problem.New(problem.Conflict, "prescription_has_it", "ใบสั่งยาที่มากับบิลมีช่องที่คุณเติมอยู่แล้ว เปลี่ยนไม่ได้ จึงยังไม่ได้บันทึก โหลดใหม่ แล้วส่งช่องที่ยังขาดพร้อมช่องอื่นที่เคยเติมไว้ตามเดิม")
)

type paperFields = saleapi.PrescriptionFields // what can be filled in

func (p prescription) fields() paperFields {
	return paperFields{PatientName: p.PatientName, PatientYears: p.PatientYears, PatientMonths: p.PatientMonths, PatientAddress: p.PatientAddress, PrescriberName: p.PrescriberName, PrescriberProfession: p.Profession, PrescriberPlace: p.Place, PrescriptionNo: p.No}
}

func filledIn(f saledb.SaleSalePrescriptionFill) paperFields {
	return paperFields{PatientName: f.PatientName, PatientYears: f.PatientYears, PatientMonths: f.PatientMonths, PatientAddress: f.PatientAddress, PrescriberName: f.PrescriberName, PrescriberProfession: f.PrescriberProfession, PrescriberPlace: f.PrescriberPlace, PrescriptionNo: f.PrescriptionNo, HasNoNumber: f.HasNoNumber}
}

// last is all that is filled in now.
func (s sheet) last() (f paperFields) {
	if n := len(s.fills); n > 0 {
		f = filledIn(s.fills[n-1])
	}
	return f
}

// now has what came, and what is filled in only where nothing did.
func (s sheet) now() paperFields {
	f, last := s.its.fields(), s.last()
	if f.PatientYears == nil && f.PatientMonths == nil {
		f.PatientYears, f.PatientMonths = last.PatientYears, last.PatientMonths
	}
	return paperFields{PatientName: cmp.Or(f.PatientName, last.PatientName), PatientYears: f.PatientYears, PatientMonths: f.PatientMonths, PatientAddress: cmp.Or(f.PatientAddress, last.PatientAddress),
		PrescriberName: cmp.Or(f.PrescriberName, last.PrescriberName), PrescriberProfession: cmp.Or(f.PrescriberProfession, last.PrescriberProfession), PrescriberPlace: cmp.Or(f.PrescriberPlace, last.PrescriberPlace), PrescriptionNo: cmp.Or(f.PrescriptionNo, last.PrescriptionNo), HasNoNumber: f.PrescriptionNo == nil && last.HasNoNumber}
}

// told is who filled in what, for who may see it.
func (s sheet) told(ctx context.Context, tx *db.Tx) ([]saleapi.PrescriptionFill, error) {
	devices, err := org.DeviceNames(ctx, tx)
	if err != nil {
		return nil, err
	}
	out, names := make([]saleapi.PrescriptionFill, len(s.fills)), map[*int64]**string{}
	for i, f := range s.fills {
		out[i] = saleapi.PrescriptionFill{StaffId: f.CreatedBy, DeviceName: devices[f.DeviceID], At: f.CreatedAt.Time, Fields: filledIn(f)}
		names[&out[i].StaffId] = &out[i].StaffName
	}
	return out, nameEach(ctx, tx, names)
}

func (h handlers) FillBillPrescription(ctx context.Context, r saleapi.FillBillPrescriptionRequestObject) (saleapi.FillBillPrescriptionResponseObject, error) {
	return saleapi.FillBillPrescription204Response{}, h.s.fillPaper(ctx, org.CallerOf(ctx).Actor, r.Id, r.Body.FillsSeen, r.Body.Fields)
}

// cleanFields is f as it is kept. No message says what somebody typed.
func cleanFields(f paperFields) (paperFields, error) {
	var wrong []problem.Field
	for _, one := range []struct {
		text **string
		name string
		most int
	}{{&f.PatientName, "patientName", 200}, {&f.PatientAddress, "patientAddress", 500}, {&f.PrescriberName, "prescriberName", 200}, {&f.PrescriberPlace, "prescriberPlace", 500}, {&f.PrescriptionNo, "prescriptionNo", 100}} { // as in readPrescription
		clean, isRight := org.Detail(*one.text, one.most)
		if *one.text = clean; !isRight {
			wrong = append(wrong, problem.Field{Name: "fields." + one.name, Message: fmt.Sprintf("ใส่ตัวอักษรหรือตัวเลข บรรทัดเดียว ไม่เกิน %d ตัวอักษร", one.most)})
		}
	}
	if f.PatientYears != nil && (*f.PatientYears < 0 || *f.PatientYears > 150) {
		wrong = append(wrong, problem.Field{Name: "fields.patientYears", Message: "ใส่อายุ 0 ถึง 150 ปี"})
	}
	if f.PatientMonths != nil && (*f.PatientMonths < 0 || *f.PatientMonths > 11) {
		wrong = append(wrong, problem.Field{Name: "fields.patientMonths", Message: "ใส่ 0 ถึง 11 เดือน"})
	}
	if f.PrescriberProfession != nil && !slices.Contains(professions, *f.PrescriberProfession) {
		wrong = append(wrong, problem.Field{Name: "fields.prescriberProfession", Message: "เลือกแพทย์ ทันตแพทย์ หรือสัตวแพทย์ชั้นหนึ่ง"})
	}
	if f.HasNoNumber && f.PrescriptionNo != nil {
		wrong = append(wrong, problem.Field{Name: "fields.hasNoNumber", Message: "ใส่เลขใบสั่ง หรือบอกว่าใบสั่งไม่มีเลข อย่างใดอย่างหนึ่ง"})
	}
	if len(wrong) > 0 {
		return f, problem.Wrong(wrong...)
	}
	return f, nil
}

// fillPaper keeps f as all that is filled in, after the fills that they saw. It changes no reason of the bill: those say what was there when it was sold.
// It takes no lock: of two at once the database keeps one, by the number of the fill, and the other hears of it.
func (s *Service) fillPaper(ctx context.Context, who db.Actor, bill int64, saw int32, f paperFields) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ViewHealth, org.EditRegister); err != nil {
			return err
		}
		me, err := seeing(ctx, tx)
		if err != nil {
			return err
		}
		its, err := me.sheetOf(ctx, tx, bill)
		if err != nil {
			return err
		}
		f, err := cleanFields(f)
		if err != nil {
			return err
		}
		n, isSame := len(its.fills), reflect.DeepEqual(f, its.last())
		if isSame && (int(saw) == n || n > 0 && int(saw) == n-1 && its.fills[n-1].CreatedBy == who.Staff) { // nothing new, or the same request again
			return nil
		} else if int(saw) != n {
			return errFilled
		}
		sold, left := lacks(its.its.fields()), lacks(f)
		for _, one := range lacks(paperFields{}) {
			if !slices.Contains(sold, one) && !slices.Contains(left, one) {
				return errHasField
			}
		}
		if err := audit.Event(ctx, tx, paperFilled, "", audit.Row{Table: "sale.sale", ID: bill}); err != nil {
			return err
		}
		added, err := saledb.New(tx).FillPrescription(ctx, saledb.FillPrescriptionParams{Sale: bill, N: saw + 1, PatientName: f.PatientName, PatientYears: f.PatientYears, PatientMonths: f.PatientMonths,
			PatientAddress: f.PatientAddress, PrescriberName: f.PrescriberName, PrescriberProfession: f.PrescriberProfession, PrescriberPlace: f.PrescriberPlace, PrescriptionNo: f.PrescriptionNo, HasNoNumber: f.HasNoNumber})
		if err == nil && added == 0 {
			err = errFilled
		}
		return err
	})
}

// PaperToFill is a bill of which the register lacks something of the prescription, for the pending work. It says nothing of whom it is for.
type PaperToFill struct {
	Bill       int64
	No, Detail string // in Thai
	Since      time.Time
}

// PapersToFill are those of a year of the shop that the person of ctx sees, the oldest first, and how many there are. One of a bill that was voided is here too: the register
// shows that sale and takes it off in another line (docs/design/04-legal.md section 8). Should a pharmacist say that it need not be whole, this is the only place to leave it out.
func PapersToFill(ctx context.Context, r db.Reader, now time.Time) (out []PaperToFill, n int64, err error) {
	if maySeeBills(ctx) != nil {
		return nil, 0, nil
	}
	all, err := readSheets(ctx, r, saledb.PrescribedBillsParams{Since: pgtype.Timestamptz{Time: now.AddDate(0, 0, -mostDays), Valid: true}, OnlyOf: viewerOf(ctx).asks().OnlyOf})
	for _, one := range all {
		missing := len(one.missing())
		if one.state == "" || missing == 0 {
			continue
		}
		if n++; n > mostOpen {
			continue
		}
		detail := map[saleapi.PrescriptionState]string{saleapi.PrescriptionCame: "ใบสั่งยา", saleapi.PrescriptionNotArrived: "ใบสั่งยาไม่มาถึง เติมจากใบกระดาษ", saleapi.PrescriptionOther: "ใบสั่งยาที่มาไม่ตรงกับบิล เติมจากใบกระดาษ"}[one.state] + fmt.Sprintf(" ขาด %d ช่อง", missing)
		if one.IsVoid {
			detail += " · ยกเลิกทั้งบิลแล้ว"
		}
		out = append(out, PaperToFill{one.ID, one.BillNo, detail, one.ListedAt.Time})
	}
	return out, n, err
}
