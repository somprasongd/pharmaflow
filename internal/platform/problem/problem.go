// Package problem is the one kind of error that a caller may read (docs/design/12-api-design.md section 8).
// Every other error becomes "internal", and only the log holds its cause. internal/server turns a Kind into a
// status of HTTP, and nobody else does.
package problem

import (
	"fmt"
	"time"
)

type Kind int

const (
	SignedOut   Kind = iota + 1 // 401
	Forbidden                   // 403
	NotFound                    // 404, also for what belongs to another shop
	Conflict                    // 409: somebody else was first
	Invalid                     // 422: breaks a rule of the shop, with the fields
	Unavailable                 // 503
	NotJSON                     // 415
	TooMany                     // 429: wait first, as after too many wrong PINs
)

// Field says what is wrong with one field of the request, in Thai.
type Field struct{ Name, Message string }

// Problem has a code for programs and a Thai message for people. Neither may hold what a person typed.
type Problem struct {
	Kind          Kind
	Code, Message string
	Fields        []Field
	Wait          time.Duration // of TooMany: how long until it can be tried again
}

func New(kind Kind, code, message string) *Problem {
	return &Problem{Kind: kind, Code: code, Message: message}
}

// MostFields is how many fields one answer names. A small request can have very many that are wrong.
const MostFields = 50

// Wrong refuses a request because of its fields.
func Wrong(fields ...Field) *Problem {
	if len(fields) > MostFields {
		return &Problem{Kind: Invalid, Code: "invalid", Message: fmt.Sprintf("ข้อมูลยังไม่ถูกต้อง มีช่องที่ผิดมากกว่านี้ แสดงแค่ %d ช่องแรก", MostFields), Fields: fields[:MostFields]}
	}
	return &Problem{Kind: Invalid, Code: "invalid", Message: "ข้อมูลยังไม่ถูกต้อง", Fields: fields}
}

func (p *Problem) Error() string { return "problem: " + p.Code }
