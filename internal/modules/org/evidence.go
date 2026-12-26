package org

import (
	"context"
	"fmt"
	"io"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/files"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Every page of a long letter fits. A shop that needs more writes down another answer.
const filesOfAnswer = 20

var (
	errNotSeen    = problem.New(problem.Conflict, "changed", "มีคนแนบไฟล์หรือบันทึกคำตอบใหม่ไปก่อน หรือครั้งก่อนของคุณบันทึกแล้ว โหลดใหม่แล้วดูก่อน")
	errAnswerFull = problem.New(problem.Conflict, "answer_full", fmt.Sprintf("คำตอบนี้มีไฟล์ครบ %d ไฟล์แล้ว ถ้ายังต้องแนบ ให้บันทึกคำตอบใหม่ เขียนให้ต่างจากเดิม เช่น บอกว่าเป็นหนังสือส่วนที่เหลือ แล้วแนบกับคำตอบนั้น", filesOfAnswer))
	errFirst      = problem.Wrong(problem.Field{Name: "reason", Message: "ไฟล์แรกของคำตอบไม่ต้องบอกเหตุผล"})
	errWhyAnother = problem.Wrong(problem.Field{Name: "reason", Message: "เลือกว่าแนบไฟล์เพิ่มเพราะอะไร"})
)

func (t Topic) attached() string { return "unconfirmed." + string(t) + "_attached" }

// Attachment is where a file goes: to an answer, after the last file that the page showed with it, 0 for none. Reason is
// for every file but the first, one of orgapi.UnconfirmedFileReason: nothing is changed or taken away.
type Attachment struct {
	Answer, After int64
	Reason        string
}

// AttachToAnswer adds a file to the last answer of a topic. As ChangeLogo, it asks for everything before the file comes
// in, to store nothing in vain, and again in the transaction that saves.
func (s *Service) AttachToAnswer(ctx context.Context, who db.Actor, shelf *files.Shelf, to Attachment, from io.Reader) error {
	var key Topic
	err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := orgdb.New(r)
		if _, err := readAuthority(ctx, q, who.Staff); err != nil {
			return err
		}
		about, err := q.AnswerToAttach(ctx, to.Answer)
		if err != nil {
			return orNoAnswer(err)
		}
		key = Topic(about.Key)
		if err := to.fits(about); err != nil {
			return err
		}
		return roomFor(ctx, r, files.Answer, 1, tooManyFiles)
	})
	if err != nil {
		return err
	}
	if from, err = files.Letter(from); err == nil {
		_, err = shelf.Add(ctx, who, files.Answer, from, key.attached(), "", func(ctx context.Context, tx *db.Tx, file int64) error {
			if _, err := lockAuthority(ctx, tx); err != nil {
				return err
			}
			q := orgdb.New(tx)
			if err := q.LockShop(ctx); err != nil { // as every answer does
				return err
			}
			about, err := q.AnswerToAttach(ctx, to.Answer)
			if err != nil {
				return orNoAnswer(err)
			}
			if err := to.fits(about); err != nil {
				return err
			}
			if err := roomFor(ctx, tx, files.Answer, 0, tooManyFiles); err != nil { // this one is counted already
				return err
			}
			return addFile(ctx, tx, to.Answer, file, to.Reason)
		})
	}
	if why := files.Refused(err); why != nil {
		return problem.Wrong(problem.Field{Name: "file", Message: why.Error()})
	}
	return err
}

func orNoAnswer(err error) error {
	if db.NoRow(err) {
		return errNoShop
	}
	return err
}

func (to Attachment) fits(about orgdb.AnswerToAttachRow) error {
	switch {
	case !about.IsLast || about.File != to.After:
		return errNotSeen
	case about.Files >= filesOfAnswer:
		return errAnswerFull
	case to.After == 0 && to.Reason != "":
		return errFirst
	case to.After != 0 && !orgapi.UnconfirmedFileReason(to.Reason).Valid():
		return errWhyAnother
	}
	return nil
}

func addFile(ctx context.Context, tx *db.Tx, answer, file int64, reason string) error {
	return orgdb.New(tx).AttachFile(ctx, orgdb.AttachFileParams{Answer: answer, File: file, Reason: reason, By: tx.Actor().Staff})
}

func tooManyFiles(whose string, most int, n files.Count) error {
	p := problem.New(problem.TooMany, "too_many_files", fmt.Sprintf("%sแนบไฟล์ครบ %d ครั้งใน 24 ชั่วโมงแล้ว รอก่อนแล้วส่งใหม่", whose, most))
	p.Wait = n.Wait
	return p
}

// confirms says whether the answers of a topic, the last one first, take away that nobody confirmed it, and what the last
// one still needs for that (document 02 section 12). Who answered and when is in every answer. One that says no confirms
// nothing. Only the page shows this: no rule of the program may ask it.
func confirms(answers []orgapi.UnconfirmedAnswered) (confirmed bool, missing []orgapi.UnconfirmedTopicMissing) {
	missing = []orgapi.UnconfirmedTopicMissing{}
	if len(answers) == 0 {
		return false, append(missing, orgapi.Answer)
	}
	last := answers[0]
	if last.LetterNo == nil {
		missing = append(missing, orgapi.LetterNo)
	}
	if len(last.Files) == 0 {
		missing = append(missing, orgapi.File)
	}
	return len(missing) == 0 && (last.Answer == can || last.Answer == conditional), missing
}
