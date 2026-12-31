package label

import (
	"context"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labeldb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const warningAdded, warningEnded = "label.warning_added", "label.warning_ended"

var errNoWarning = problem.New(problem.NotFound, "not_found", "ไม่พบคำเตือนนี้ของร้าน")

// isWarning is of the parts of the central data that go in the field for warnings.
func isWarning(part labelapi.LabelPhrasePart) bool {
	return part == labelapi.LabelPhrasePartWarning || part == labelapi.LabelPhrasePartStorage
}

func wrongWarning(message string) error {
	return problem.Wrong(problem.Field{Name: "text", Message: message})
}

// warnings is what the pharmacists of the legal entity of a transaction keep to put on labels.
func warnings(ctx context.Context, r db.Reader) ([]labelapi.LabelWarning, error) {
	rows, err := labeldb.New(r).ListWarnings(ctx)
	all := make([]labelapi.LabelWarning, 0, len(rows))
	for _, w := range rows {
		all = append(all, labelapi.LabelWarning{Id: w.ID, Text: w.TextTh})
	}
	return all, err
}

// addWarning keeps what a pharmacist typed. The same words once more are what is there already.
func (s *Service) addWarning(ctx context.Context, who db.Actor, typed string) (out labelapi.LabelWarningAdded, err error) {
	text, ok := org.Detail(&typed, mostPrinted)
	if !ok || text == nil || strings.ContainsAny(*text, "{}") || likeBarcode.MatchString(*text) || likeBarcode.MatchString(pressed(*text)) {
		return out, wrongWarning("ใส่ข้อความไม่เกิน 300 ตัวอักษร ไม่มีวงเล็บปีกกา และไม่มีเลขเหมือน Barcode")
	}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.EditGoods, org.Classify); err != nil {
			return err
		}
		central, err := s.drugs.PhrasesToChoose(ctx, tx)
		if err != nil {
			return err
		} else if slices.ContainsFunc(central, func(p drugref.PhraseToChoose) bool {
			return p.Text == *text && isWarning(labelapi.LabelPhrasePart(p.Part))
		}) {
			return wrongWarning("มีข้อความกลางนี้ให้ติ๊กอยู่แล้ว")
		}
		q := labeldb.New(tx)
		if err := q.LockWarning(ctx, *text); err != nil {
			return err
		}
		id, err := q.FindWarning(ctx, *text)
		out = labelapi.LabelWarningAdded{Id: id, Text: *text, IsNew: db.NoRow(err)}
		if !out.IsNew {
			return err
		} else if err := audit.Do(ctx, tx, warningAdded, ""); err != nil {
			return err
		}
		out.Id, err = q.AddWarning(ctx, labeldb.AddWarningParams{Text: *text, By: who.Staff})
		return err
	})
	return out, err
}

// retireWarning takes one off the list. Every label keeps its own words.
func (s *Service) retireWarning(ctx context.Context, who db.Actor, id int64) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.EditGoods, org.Classify); err != nil {
			return err
		}
		q := labeldb.New(tx)
		isEnded, err := q.IsWarningEnded(ctx, id)
		if db.NoRow(err) {
			return errNoWarning
		} else if err != nil || isEnded {
			return err
		} else if err := audit.Do(ctx, tx, warningEnded, ""); err != nil {
			return err
		}
		return q.EndWarning(ctx, labeldb.EndWarningParams{ID: id, By: who.Staff})
	})
}
