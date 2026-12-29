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

const (
	inCharge, substitute = "in_charge", "substitute"

	mostSubstituteDays = 60 // docs/design/04-legal.md section 4, which a pharmacist still has to confirm. The database has it too
)

// postNames are the kinds of a post, with the Thai for the page of the trace.
var postNames = map[string]string{inCharge: "ผู้มีหน้าที่ปฏิบัติการ", substitute: "ผู้แทน"}

var (
	errNoPost      = problem.New(problem.NotFound, "not_found", "ไม่พบรายการนี้")
	errPostChanged = problem.New(problem.Conflict, "changed", "รายการนี้ถูกแก้หรือยกเลิกไปแล้ว โหลดใหม่แล้วดูอีกครั้ง")
	errPostEnded   = problem.New(problem.Conflict, "ended", "รายการเหมือนกันนี้เคยบันทึกไว้แล้ว และถูกแก้หรือยกเลิกไปแล้ว จึงยังไม่ได้บันทึก")
)

// postForm is what somebody says of a pharmacist in charge of the shop, or of one who stands in. Days are Thai days, and "" or 0 is not known.
type postForm struct {
	staff, replaces              int64
	kind, starts, ends, notified string
	ref                          string
}

func isThaiDay(day string) bool {
	at, err := time.Parse(time.DateOnly, day)
	return err == nil && at.Year() >= 2000 && at.Year() < 2400
}

// isShort reports whether a substitute stays no longer than the law lets one. Both are days.
func (f postForm) isShort() bool {
	first, _ := time.Parse(time.DateOnly, f.starts)
	last, _ := time.Parse(time.DateOnly, f.ends)
	return last.Before(first.AddDate(0, 0, mostSubstituteDays))
}

// clean makes one form of what was typed and says everything that is wrong at once.
func (f *postForm) clean(today string) (wrong []problem.Field) {
	add := func(field, message string) { wrong = append(wrong, problem.Field{Name: field, Message: message}) }
	stands := f.kind == substitute
	if postNames[f.kind] == "" {
		add("type", "เลือกผู้มีหน้าที่ปฏิบัติการหรือผู้แทน")
	}
	starts := isThaiDay(f.starts)
	if !starts {
		add("startsOn", "ใส่วันเริ่มที่มีจริง")
	}
	switch ends := isThaiDay(f.ends); {
	case f.ends == "" && stands:
		add("endsOn", "ผู้แทนต้องมีวันสิ้นสุด")
	case f.ends != "" && (!ends || starts && f.ends < f.starts):
		add("endsOn", "ใส่วันสิ้นสุดที่มีจริงและไม่ก่อนวันเริ่ม")
	case ends && starts && stands && !f.isShort():
		add("endsOn", "ผู้แทนอยู่ได้ไม่เกิน 60 วันนับวันแรก")
	}
	switch told := isThaiDay(f.notified); {
	case f.notified != "" && !told:
		add("notifiedOn", "ใส่วันที่แจ้งที่มีจริง")
	case f.notified > today:
		add("notifiedOn", "วันที่แจ้งต้องไม่เกินวันนี้")
	case stands && (!told || starts && f.notified >= f.starts):
		add("notifiedOn", "ผู้แทนต้องแจ้งก่อนวันเริ่ม แจ้งวันเดียวกันไม่นับ")
	}
	if stands && (f.replaces == 0 || f.replaces == f.staff) {
		add("replacesStaffId", "เลือกว่าแทนใคร ซึ่งต้องไม่ใช่คนเดียวกัน")
	} else if !stands && f.replaces != 0 {
		add("replacesStaffId", "ใส่ว่าแทนใครได้เฉพาะผู้แทน")
	}
	if f.ref = plain(f.ref); f.ref != "" && !readable(f.ref, 100) {
		add("noticeRef", "ใส่เลขอ้างการแจ้ง ไม่เกิน 100 ตัวอักษร หรือเว้นว่างถ้าไม่ทราบ")
	}
	return wrong
}

// holds is the rule that a device goes by (packages/rules/src/gates/pharmacist.ts), for a post that was saved: the database has no other.
// test/cases/pharmacist-posts.json holds for both.
func (f postForm) holds(day string) bool { return f.starts <= day && (f.ends == "" || f.ends >= day) }

// post is one row, as it was saved.
type post struct {
	orgdb.ReadPostsRow
	postForm
}

// counts reports whether nothing took its place and it is no cancellation.
func (p post) counts() bool { return p.ReplacedBy == 0 && !p.IsCancelled }

// isLike reports whether both say the same of who has which duty on which days, whatever is known of the notice.
func (f postForm) isLike(g postForm) bool {
	f.notified, f.ref, g.notified, g.ref = "", "", "", ""
	return f == g
}

// readPosts gives all that was ever saved in this shop, and who can be in one now.
func readPosts(ctx context.Context, r db.Reader) (all []post, here []orgdb.ListPharmacistsRow, err error) {
	q := orgdb.New(r)
	rows, err := q.ReadPosts(ctx)
	if err != nil {
		return nil, nil, err
	}
	for _, p := range rows {
		all = append(all, post{p, postForm{staff: p.StaffID, replaces: p.ReplacesStaffID, kind: p.Type, starts: p.StartsOn, ends: p.EndsOn, notified: p.NotifiedOn, ref: p.NoticeRef}})
	}
	here, err = q.ListPharmacists(ctx)
	return all, here, err
}

func among(here []orgdb.ListPharmacistsRow, staff int64) bool {
	return slices.ContainsFunc(here, func(p orgdb.ListPharmacistsRow) bool { return p.ID == staff })
}

// postChange is what happens to a post that is there. of 0: none, and a new one is added.
type postChange struct {
	of, seen int64 // seen: for a new one, the last end of one like it that they know of
	reason   string
	cancels  bool
}

// savePost adds a row and changes none. Nothing is saved when it is as that already, also sent again because the first answer was lost.
func (s *Service) savePost(ctx context.Context, who db.Actor, form postForm, c postChange) error {
	if c.reason = plain(c.reason); c.of != 0 && !readable(c.reason, 200) {
		return errReason
	}
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		held, err := lockHeld(ctx, tx, form.staff) // the person too, so that nobody closes them meanwhile
		if err != nil {
			return err
		} else if held[RecordDuty] == "" {
			return ErrForbidden
		}
		q, form := orgdb.New(tx), form // this may run again
		if err := q.LockShop(ctx); err != nil {
			return err
		}
		all, here, err := readPosts(ctx, tx)
		if err != nil {
			return err
		}
		today, err := q.Today(ctx)
		if err != nil {
			return err
		}
		var wrong []problem.Field
		if !c.cancels {
			wrong = form.clean(today)
		}
		mayHaveLeft, action := false, postAdded
		if c.of == 0 {
			if slices.ContainsFunc(all, func(p post) bool { return p.counts() && p.postForm == form }) {
				return nil
			}
			// Whoever sends again after a lost answer would undo what somebody did meanwhile.
			if slices.ContainsFunc(all, func(p post) bool { return p.ReplacedBy > c.seen && p.postForm == form }) {
				return errPostEnded
			}
		} else {
			i := slices.IndexFunc(all, func(p post) bool { return p.ID == c.of })
			if i < 0 {
				return errNoPost
			}
			was := all[i]
			if action = postChanged; c.cancels {
				action, form = postCancelled, was.postForm
			}
			if !was.counts() {
				if slices.ContainsFunc(all, func(p post) bool {
					return p.ReplacesID == c.of && p.ReplacedBy == 0 && p.postForm == form && p.IsCancelled == c.cancels && p.Reason == c.reason && p.CreatedBy == who.Staff
				}) {
					return nil
				}
				return errPostChanged
			}
			if !c.cancels && was.postForm == form {
				return nil
			}
			if !c.cancels && slices.ContainsFunc(all, func(p post) bool { return p.ID != c.of && p.counts() && p.isLike(form) }) {
				wrong = append(wrong, problem.Field{Name: "staffId", Message: "คนนี้มีรายการแบบเดียวกันในช่วงเดียวกันที่นับอยู่แล้ว ถ้าไม่ใช้รายการนี้ให้ยกเลิก"})
			}
			mayHaveLeft = c.cancels || form.staff == was.staff && form.ends != "" && form.ends <= today
		}
		if !mayHaveLeft && !among(here, form.staff) {
			wrong = append(wrong, problem.Field{Name: "staffId", Message: "เลือกเภสัชกรของสาขานี้ที่ยังทำงานอยู่และมีเลขใบประกอบวิชาชีพ"})
		}
		if form.kind == substitute && form.replaces != 0 && form.replaces != form.staff && !among(here, form.replaces) && !slices.ContainsFunc(all, func(p post) bool { return p.staff == form.replaces || p.replaces == form.replaces }) {
			wrong = append(wrong, problem.Field{Name: "replacesStaffId", Message: "เลือกเภสัชกรของสาขานี้ หรือคนที่เคยมีชื่อในรายการนี้"})
		}
		if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		if err := audit.Do(ctx, tx, action, c.reason); err != nil {
			return err
		}
		return q.AddPost(ctx, orgdb.AddPostParams{Staff: form.staff, Type: form.kind, ReplacesStaff: form.replaces, StartsOn: form.starts, EndsOn: form.ends, NotifiedOn: form.notified, NoticeRef: form.ref,
			Replaces: c.of, IsCancelled: c.cancels, Reason: c.reason})
	})
}

// postsUntil are those that hold today or on a day until last, as a device gets them.
func postsUntil(all []post, here []orgdb.ListPharmacistsRow, today, last string) []orgapi.OfflinePost {
	out := []orgapi.OfflinePost{}
	for _, p := range all {
		if p.counts() && among(here, p.staff) && p.starts <= last && p.holds(max(p.starts, today)) {
			out = append(out, orgapi.OfflinePost{StaffId: p.staff, Type: orgapi.PharmacistPostType(p.kind), StartsOn: p.starts, EndsOn: day(p.ends), NotifiedOn: day(p.notified)})
		}
	}
	return out
}

func (h handlers) ListPharmacistPosts(ctx context.Context, _ orgapi.ListPharmacistPostsRequestObject) (orgapi.ListPharmacistPostsResponseObject, error) {
	out := orgapi.ListPharmacistPosts200JSONResponse{Posts: []orgapi.PharmacistPost{}, Pharmacists: []orgapi.PersonToUnlock{}}
	return &out, h.s.db.Read(ctx, CallerOf(ctx).Actor, func(ctx context.Context, r db.Reader) error {
		q := orgdb.New(r)
		if now, err := q.Working(ctx, r.Actor().Staff); err != nil && !db.NoRow(err) {
			return err
		} else if err != nil || personOf(now).rights()[RecordDuty] == "" { // taken after the guard let them in
			return ErrForbidden
		}
		all, here, err := readPosts(ctx, r)
		if err != nil {
			return err
		}
		today, err := q.Today(ctx)
		for _, p := range all {
			state := orgapi.PostOver
			switch {
			case p.IsCancelled:
				state = orgapi.PostCancelled
			case p.ReplacedBy != 0:
				state = orgapi.PostReplaced
			case p.starts > today:
				state = orgapi.PostLater
			case p.holds(today):
				state = orgapi.PostNow
			}
			one := orgapi.PharmacistPost{Id: p.ID, State: state, Staff: p.Staff, ReplacesStaff: orNil(p.ReplacesStaff), Reason: orNil(p.Reason), SavedAt: p.CreatedAt.Time, SavedBy: p.SavedBy,
				Post: orgapi.PharmacistPostInput{StaffId: p.staff, Type: orgapi.PharmacistPostType(p.kind), StartsOn: p.starts, EndsOn: day(p.ends), NotifiedOn: day(p.notified), NoticeRef: orNil(p.ref)}}
			if p.replaces != 0 {
				one.Post.ReplacesStaffId = &p.replaces
			}
			if p.ReplacesID != 0 {
				one.ReplacesId = &p.ReplacesID
			}
			out.Posts = append(out.Posts, one)
		}
		for _, p := range here {
			out.Pharmacists = append(out.Pharmacists, orgapi.PersonToUnlock{Id: p.ID, Name: p.Name})
		}
		return err
	})
}

func postOf(in orgapi.PharmacistPostInput) postForm {
	f := postForm{staff: in.StaffId, kind: string(in.Type), starts: in.StartsOn}
	if in.ReplacesStaffId != nil {
		f.replaces = *in.ReplacesStaffId
	}
	for to, from := range map[*string]*string{&f.ends: in.EndsOn, &f.notified: in.NotifiedOn, &f.ref: in.NoticeRef} {
		if from != nil {
			*to = *from
		}
	}
	return f
}

func (h handlers) AddPharmacistPost(ctx context.Context, r orgapi.AddPharmacistPostRequestObject) (orgapi.AddPharmacistPostResponseObject, error) {
	var c postChange
	if r.Params.Seen != nil {
		c.seen = *r.Params.Seen
	}
	return orgapi.AddPharmacistPost204Response{}, h.s.savePost(ctx, CallerOf(ctx).Actor, postOf(*r.Body), c)
}

// endPost changes or cancels one. 0 would be a new one in savePost.
func (h handlers) endPost(ctx context.Context, form postForm, c postChange) error {
	if c.of <= 0 {
		return errNoPost
	}
	return h.s.savePost(ctx, CallerOf(ctx).Actor, form, c)
}

func (h handlers) ChangePharmacistPost(ctx context.Context, r orgapi.ChangePharmacistPostRequestObject) (orgapi.ChangePharmacistPostResponseObject, error) {
	err := h.endPost(ctx, postOf(r.Body.Details), postChange{of: r.Id, reason: r.Body.Reason})
	if !errors.Is(err, errReason) { // that one is not of the details
		err = inside("details", err)
	}
	return orgapi.ChangePharmacistPost204Response{}, err
}

func (h handlers) CancelPharmacistPost(ctx context.Context, r orgapi.CancelPharmacistPostRequestObject) (orgapi.CancelPharmacistPostResponseObject, error) {
	return orgapi.CancelPharmacistPost204Response{}, h.endPost(ctx, postForm{}, postChange{of: r.Id, reason: r.Body.Reason, cancels: true})
}
