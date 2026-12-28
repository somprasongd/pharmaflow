package org

import (
	"context"
	"regexp"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	mostPayChannels = 30 // also those that are not in use: nothing is removed
	promptPay       = "promptpay"
)

// methodNames are the ways to pay that a shop can name, with the Thai for the page of the trace. The database has the same ones.
var methodNames = map[string]string{promptPay: "พร้อมเพย์", "transfer": "โอน", "card": "บัตร", "other": "อื่น ๆ"}

// accountNumber is as many digits as an account, a card or PromptPay has, with anything but letters between them. Four of them may tell two accounts apart.
var accountNumber = regexp.MustCompile(`(\p{N}[^\p{L}\p{N}]*){9}`)

// promptPayForm: a mobile phone, a tax number or ID card, and an e-Wallet. The database has the same one.
var promptPayForm = regexp.MustCompile(`^(0[689][0-9]{8}|[0-9]{13}|[0-9]{15})$`)

var (
	errChannelName  = problem.New(problem.Conflict, "name_used", "มีช่องทางชื่อนี้ที่ใช้อยู่แล้ว ใช้ชื่ออื่น")
	errManyChannels = problem.New(problem.Conflict, "too_many", "มีช่องทางครบ 30 ช่องทางแล้ว รวมที่เลิกใช้ ให้แก้ช่องทางที่เลิกใช้แล้วเปิดใช้ใหม่")
	errLosesNumber  = problem.Field{Name: "method", Message: "ช่องทางนี้มีเลขพร้อมเพย์ซึ่งจะหายไป และหน้านี้ยังไม่รู้จักเลขนั้น โหลดหน้าใหม่แล้วเปลี่ยนวิธีอีกครั้ง"}
	errNoChannel    = problem.New(problem.NotFound, "not_found", "ไม่พบช่องทางนี้")
)

// PayChannel is what this shop calls a way to pay that is not cash.
type PayChannel = orgdb.ReadPayChannelsRow

// PayChannelsOf are those in use, for a module that gives them to a device.
func PayChannelsOf(ctx context.Context, r db.Reader) ([]PayChannel, error) {
	all, err := orgdb.New(r).ReadPayChannels(ctx)
	return slices.DeleteFunc(all, func(c PayChannel) bool { return c.IsRetired }), err
}

// savePayChannel changes one, or adds one when it has no id. Nothing is saved when it is as that already.
func (s *Service) savePayChannel(ctx context.Context, who db.Actor, c orgapi.PayChannelToSave) error {
	var wrong []problem.Field
	if c.Name = plain(c.Name); !readable(c.Name, 50) {
		wrong = append(wrong, problem.Field{Name: "name", Message: "ใส่ชื่อช่องทาง ไม่เกิน 50 ตัวอักษร"})
	} else if accountNumber.MatchString(c.Name) {
		wrong = append(wrong, problem.Field{Name: "name", Message: "ชื่อต้องไม่มีเลขบัญชี เลขบัตร หรือเลขพร้อมเพย์ ใส่แค่ 4 ตัวท้ายถ้าต้องแยกบัญชี"})
	}
	if methodNames[string(c.Method)] == "" {
		wrong = append(wrong, problem.Field{Name: "method", Message: "เลือกพร้อมเพย์ โอน บัตร หรืออื่น ๆ"})
	}
	var number *string // none, also when a new one does not say. For one that is there: see below
	if c.PromptpayId != nil {
		number = orNil(taxIDOnly.Replace(plain(*c.PromptpayId)))
	}
	if number != nil && c.Method != promptPay {
		wrong = append(wrong, problem.Field{Name: "promptpayId", Message: "ใส่เลขพร้อมเพย์ได้เฉพาะเมื่อวิธีเป็นพร้อมเพย์"})
	} else if number != nil && !promptPayForm.MatchString(*number) {
		wrong = append(wrong, problem.Field{Name: "promptpayId", Message: "ใส่เบอร์มือถือ 10 หลัก เลขผู้เสียภาษีหรือเลขประจำตัวประชาชน 13 หลัก หรือ e-Wallet 15 หลัก หรือเว้นว่าง"})
	}
	if c.Id == nil && c.IsRetired {
		wrong = append(wrong, problem.Field{Name: "isRetired", Message: "ช่องทางใหม่ต้องเปิดใช้"})
	}
	if len(wrong) > 0 {
		return problem.Wrong(wrong...)
	}
	err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		if _, err := lockAuthority(ctx, tx); err != nil {
			return err
		}
		if err := q.LockShop(ctx); err != nil {
			return err
		}
		all, err := q.ReadPayChannels(ctx)
		if err != nil {
			return err
		}
		i := slices.IndexFunc(all, func(now PayChannel) bool {
			if c.Id == nil { // sent again, because the first answer was lost
				return now.CreatedBy == who.Staff && now.Version == 1 && now.Name == c.Name
			}
			return now.ID == *c.Id
		})
		number := number                                   // this may run again
		if c.Id != nil && i >= 0 && c.PromptpayId == nil { // a page from before there were numbers
			number = all[i].PromptpayID
		}
		if i >= 0 && (all[i].Name == c.Name && all[i].Method == string(c.Method) && same(all[i].PromptpayID, number) && all[i].NeedsReference == c.NeedsReference && all[i].IsRetired == c.IsRetired) {
			return nil
		}
		switch {
		case c.Id == nil && len(all) >= mostPayChannels:
			return errManyChannels
		case c.Id != nil && i < 0:
			return errNoChannel
		case c.Id != nil && all[i].Version != c.Version:
			return errDetailsChanged
		case c.Id != nil && number != nil && c.Method != promptPay:
			return problem.Wrong(errLosesNumber)
		}
		if c.Id == nil {
			if err := audit.Do(ctx, tx, channelAdded, ""); err != nil {
				return err
			}
			return q.AddPayChannel(ctx, orgdb.AddPayChannelParams{Name: c.Name, Method: string(c.Method), PromptpayID: number, NeedsReference: c.NeedsReference, By: who.Staff})
		}
		if err := audit.Do(ctx, tx, channelChanged, ""); err != nil {
			return err
		}
		return q.ChangePayChannel(ctx, orgdb.ChangePayChannelParams{ID: *c.Id, Name: c.Name, Method: string(c.Method), PromptpayID: number, NeedsReference: c.NeedsReference, IsRetired: c.IsRetired, By: who.Staff})
	})
	if db.Violated(err) == "pay_channel_name" {
		return errChannelName
	}
	return err
}

func (h handlers) ListPayChannels(ctx context.Context, _ orgapi.ListPayChannelsRequestObject) (orgapi.ListPayChannelsResponseObject, error) {
	out := orgapi.ListPayChannels200JSONResponse{}
	return &out, h.s.db.Read(ctx, CallerOf(ctx).Actor, func(ctx context.Context, r db.Reader) error {
		all, err := orgdb.New(r).ReadPayChannels(ctx)
		for _, c := range all {
			out = append(out, orgapi.PayChannel{Id: c.ID, Name: c.Name, Method: orgapi.PayMethod(c.Method), PromptpayId: c.PromptpayID, NeedsReference: c.NeedsReference, IsRetired: c.IsRetired, Version: c.Version})
		}
		return err
	})
}

func (h handlers) SavePayChannel(ctx context.Context, r orgapi.SavePayChannelRequestObject) (orgapi.SavePayChannelResponseObject, error) {
	return orgapi.SavePayChannel204Response{}, h.s.savePayChannel(ctx, CallerOf(ctx).Actor, *r.Body)
}
