package app

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/store"
	"golang.org/x/crypto/argon2"
)

// How a pharmacist approves a sale while the server is away:
//   - The counter seals the PIN together with this very bill for the server's public key. Nobody can open it at the counter,
//     and it fits no other bill. The server checks it when the bill arrives, so an approval cannot be made up.
//   - To catch typing errors at once, the counter knows 8 bits of a slow hash. About 1 wrong PIN in 256 passes there and is
//     found later by the server. Somebody who copies those 8 bits still has thousands of 6-digit PINs left to choose from.
type approval struct {
	StaffID int    `json:"staffId"`
	Sealed  string `json:"sealed"`
}

const hintIter = 200_000

var b64 = base64.StdEncoding
var pinForm = regexp.MustCompile(`^\d{6}$`)

func pinHash(pin string, salt []byte) []byte {
	return argon2.IDKey([]byte(pin), salt, 2, 19*1024, 1, 32)
}

func (a *App) setPIN(ctx context.Context, staff int, pin string, from time.Time) error {
	if !pinForm.MatchString(pin) {
		return fiber.NewError(400, "PIN ต้องเป็นตัวเลข 6 หลัก")
	}
	s1, s2 := make([]byte, 16), make([]byte, 16)
	rand.Read(s1)
	rand.Read(s2)
	h, err := pbkdf2.Key(sha256.New, pin, s2, hintIter, 32)
	if err != nil {
		return err
	}
	_, err = a.db.Load().Exec(ctx, "insert into staff_pin(staff_id,valid_from,hash,salt,hint) values($1,$2,$3,$4,$5)",
		staff, store.Time(from), b64.EncodeToString(append(s1, pinHash(pin, s1)...)), b64.EncodeToString(s2), int(h[0]))
	return err
}

func (a *App) staffHTTP(c fiber.Ctx) error {
	var r struct {
		ID  int    `json:"id"`
		PIN string `json:"pin"`
	}
	if err := json.Unmarshal(c.Body(), &r); err != nil {
		return fiber.NewError(400, err.Error())
	}
	if err := a.setPIN(c.Context(), r.ID, r.PIN, time.Now()); err != nil {
		return err
	}
	return c.JSON("ok")
}

type staffRow struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
	Salt string `json:"salt"`
	Hint int    `json:"hint"`
}

func (a *App) staffForCounters(ctx context.Context) ([]staffRow, string, error) {
	out := []staffRow{}
	rows, err := a.db.Load().Query(ctx, `select s.id,s.name,p.salt,p.hint from staff s join staff_pin p on p.staff_id=s.id
		where p.valid_from=(select max(valid_from) from staff_pin q where q.staff_id=s.id) order by s.id`)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	for rows.Next() {
		var s staffRow
		if err := rows.Scan(&s.ID, &s.Name, &s.Salt, &s.Hint); err != nil {
			return nil, "", err
		}
		out = append(out, s)
	}
	k, err := approvalKey(ctx, a.db.Load())
	if err != nil {
		return nil, "", err
	}
	return out, b64.EncodeToString(k.PublicKey().Bytes()), rows.Err()
}

// The key lives in the database, so a restored server can still open what was sealed before.
func approvalKey(ctx context.Context, d *store.DB) (*ecdh.PrivateKey, error) {
	var s string
	if err := d.QueryRow(ctx, "select value from meta where key='approval_key'").Scan(&s); err != nil {
		return nil, err
	}
	b, err := b64.DecodeString(s)
	if err != nil {
		return nil, err
	}
	return ecdh.P256().NewPrivateKey(b)
}

// billText is what an approval is tied to. web/src/approve.ts builds the same text.
func billText(b bill) string {
	var s strings.Builder
	fmt.Fprintf(&s, "%s|%d", b.ID, b.Total)
	for _, l := range b.Lines {
		fmt.Fprintf(&s, "|%d:%d:%d:%d", l.ProductID, l.LotID, l.Qty, l.Price)
	}
	return s.String()
}

func sealKey(shared []byte) (cipher.AEAD, error) {
	k, err := hkdf.Key(sha256.New, shared, nil, "pharmaflow approval", 32)
	if err != nil {
		return nil, err
	}
	blk, err := aes.NewCipher(k)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(blk)
}

func openSeal(k *ecdh.PrivateKey, b bill) (string, error) {
	raw, err := b64.DecodeString(b.Approval.Sealed)
	if err != nil || len(raw) < 65+12+16 {
		return "", errors.New("รูปแบบการอนุมัติผิด")
	}
	pub, err := ecdh.P256().NewPublicKey(raw[:65])
	if err != nil {
		return "", err
	}
	sh, err := k.ECDH(pub)
	if err != nil {
		return "", err
	}
	g, err := sealKey(sh)
	if err != nil {
		return "", err
	}
	p, err := g.Open(nil, raw[65:77], raw[77:], []byte(billText(b)))
	return string(p), err
}

// checkApproval says "ok", "old-pin" or what is wrong. A bill is never refused: the medicine has already left the shop.
func checkApproval(ctx context.Context, d *store.DB, b bill) (string, error) {
	if b.Approval == nil {
		return "missing", nil
	}
	k, err := approvalKey(ctx, d)
	if err != nil {
		return "", err
	}
	pin, err := openSeal(k, b)
	if err != nil {
		return "forged", nil
	}
	rows, err := d.Query(ctx, "select hash,valid_from from staff_pin where staff_id=$1 order by valid_from desc", b.Approval.StaffID)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	newest := true
	for rows.Next() {
		var h string
		var from any
		if err := rows.Scan(&h, &from); err != nil {
			return "", err
		}
		raw, err := b64.DecodeString(h)
		if err != nil || len(raw) < 17 {
			return "", errors.New("bad PIN record")
		}
		if subtle.ConstantTimeCompare(pinHash(pin, raw[:16]), raw[16:]) == 1 {
			if newest {
				return "ok", nil
			}
			return "old-pin", rows.Err()
		}
		newest = false
	}
	return "wrong-pin", rows.Err()
}

// review lists what the owner or pharmacist must look at.
func (a *App) review(c fiber.Ctx) error {
	out := []fiber.Map{}
	rows, err := a.db.Load().Query(c.Context(), "select bill_no,coalesce(needs_review,''),coalesce(approval,''),coalesce(approved_by,0) from sale where needs_review is not null or approval is not null order by bill_no")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var n, m, s string
		var by int
		if err := rows.Scan(&n, &m, &s, &by); err != nil {
			return err
		}
		out = append(out, fiber.Map{"billNo": n, "review": m, "approval": s, "by": by})
	}
	return c.JSON(out)
}
