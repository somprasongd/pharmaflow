package org

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"

	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// The cost of one hash: 19 MiB and 2 passes, one of the settings of equal strength that OWASP names as the least
// (https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). The whole program should fit in
// 500 MB, and slots below lets three run at once. A hash says its own cost, so this can change later. No cost protects
// a PIN from somebody who has the database: there are only a million (docs/design/06-offline-printing.md section 2).
const (
	hashMemory = 19 * 1024 // KiB
	hashPasses = 2
)

var plain64 = base64.RawStdEncoding

var stretch = argon2.IDKey // a test counts how often it runs

func random(n int) []byte {
	b := make([]byte, n)
	_, _ = rand.Read(b) // never fails: Go stops the program instead
	return b
}

// hashOf makes a hash to keep. Only while a slot is taken.
func hashOf(secret string) string {
	salt := random(16)
	key := stretch([]byte(secret), salt, hashPasses, hashMemory, 1, 32)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=1$%s$%s", argon2.Version, hashMemory, hashPasses, plain64.EncodeToString(salt), plain64.EncodeToString(key))
}

// matches reports whether hash was made of secret. Only while a slot is taken. Against "", for somebody without a
// secret, it does the same work and says no: the time of an answer tells nothing.
func matches(hash, secret string) bool {
	exists := hash != ""
	if !exists {
		hash = nobodys()
	}
	var version, memory, passes uint32
	var rest string
	if _, err := fmt.Sscanf(hash, "$argon2id$v=%d$m=%d,t=%d,p=1$%s", &version, &memory, &passes, &rest); err != nil || version != argon2.Version {
		return false
	}
	first, second, _ := strings.Cut(rest, "$")
	salt, wrongSalt := plain64.DecodeString(first)
	key, wrongKey := plain64.DecodeString(second)
	if wrongSalt != nil || wrongKey != nil || len(key) != 32 {
		return false
	}
	return subtle.ConstantTimeCompare(stretch([]byte(secret), salt, passes, memory, 1, 32), key) == 1 && exists
}

var nobodys = sync.OnceValue(func() string { return hashOf(rand.Text()) })

// slots is how many hashes run at once. A request takes one before it opens a transaction: one that waits holds no
// connection and no lock.
type slots chan struct{}

// patience is how long a request waits for a slot. A test has its own.
var patience = 5 * time.Second

var errBusy = problem.New(problem.Unavailable, "busy", "มีคนเข้าใช้พร้อมกันมาก รอสักครู่แล้วลองใหม่")

func (s slots) take(ctx context.Context) (free func(), err error) {
	late := time.NewTimer(patience)
	defer late.Stop()
	select {
	case s <- struct{}{}:
		return func() { <-s }, nil
	case <-late.C:
		return nil, errBusy
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// newToken is what the cookie of a device holds. The database has its digest, without salt or cost: nobody guesses 32
// random bytes.
func newToken() string { return base64.RawURLEncoding.EncodeToString(random(32)) }

func digest(text string) []byte {
	sum := sha256.Sum256([]byte(text))
	return sum[:]
}

// hintOf is the first byte of SHA-256(salt, PIN). See org.staff_pin.
func hintOf(salt []byte, pin string) int16 { return int16(digest(string(salt) + pin)[0]) }

// pause is how long somebody waits after 5 wrong ones in 24 hours. Each one after that doubles it.
type pause struct{ first, most time.Duration }

var (
	pinPause      = pause{5 * time.Minute, time.Hour}
	passwordPause = pause{time.Minute, 15 * time.Minute}
)

func (p pause) after(wrong int64) time.Duration {
	if wrong < 5 {
		return 0
	}
	return min(p.first<<min(wrong-5, 10), p.most)
}

// paused is the refusal with the time when it ends, or nil when it is over.
func (p pause) paused(code string, wrong int64, last, now time.Time) error {
	until := last.Add(p.after(wrong))
	if !now.Before(until) {
		return nil
	}
	thai := until.Add(time.Minute - 1).In(time.FixedZone("", 7*60*60)).Format("15:04")
	refusal := problem.New(problem.TooMany, code, "ใส่ผิดหลายครั้งจึงพักไว้ก่อน ลองใหม่ได้ตั้งแต่ "+thai+" น.")
	refusal.Wait = until.Sub(now)
	return refusal
}
