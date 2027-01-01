package org

import (
	"context"
	"crypto/ecdh"
	"crypto/hpke"
	"crypto/sha256"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// How a till seals a PIN while it has no server, and only the server opens it: HPKE (RFC 9180) in base mode, which Go has and a browser
// can do with WebCrypto. A sealed PIN is the key that the till made for it, 65 bytes, and then what is encrypted. web/src/local/pin.ts
// does the other half, and test/cases/sealed-pin.json holds both to the same. Base mode does not say who sealed it: a PIN does.
var (
	sealKEM  = hpke.DHKEM(ecdh.P256())
	sealKDF  = hpke.HKDFSHA256()
	sealAEAD = hpke.AES256GCM()
)

const (
	sealInfo  = "pharmaflow pin 1" // another number when anything about the seal changes
	sealPoint = 65

	offlineDays = 7 // less than the 60 days that org.pin_key_secret still opens with a key that was replaced
)

// offlineUnlock is what a device needs to be unlocked without a server.
type offlineUnlock struct {
	people []orgdb.PeopleOfflineRow
	key    orgdb.PinKeyNowRow
	posts  []post // with everybody who can be in one now
	here   []orgdb.ListPharmacistsRow
}

// offline reads it for somebody who unlocked the device, and makes a key first when there is none to seal with.
func (s *Service) offline(ctx context.Context, who db.Actor) (o offlineUnlock, err error) {
	read := func(ctx context.Context, r db.Reader) error {
		q := orgdb.New(r)
		if _, err := q.ReadDevice(ctx, who.Device); db.NoRow(err) { // revoked after the guard let it in
			return errSignedOut
		} else if err != nil {
			return err
		}
		var err error
		if o.people, err = q.PeopleOffline(ctx); err != nil {
			return err
		}
		if !slices.ContainsFunc(o.people, func(p orgdb.PeopleOfflineRow) bool { return p.ID == who.Staff }) { // closed since then
			return ErrLocked
		}
		if o.posts, o.here, err = readPosts(ctx, r); err != nil {
			return err
		}
		o.key, err = q.PinKeyNow(ctx)
		return err
	}
	if err = s.db.Read(ctx, who, read); !db.NoRow(err) {
		return o, err
	}
	private, err := sealKEM.GenerateKey()
	if err != nil {
		return o, err
	}
	secret, err := private.Bytes()
	if err != nil {
		return o, err
	}
	if err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		return orgdb.New(tx).KeepPinKey(ctx, orgdb.KeepPinKeyParams{PublicKey: private.PublicKey().Bytes(), PrivateKey: secret})
	}); err != nil {
		return o, err
	}
	return o, s.db.Read(ctx, who, read) // also when another request made the key
}

// ForgetPINKeys removes the secret half of every key that is too old to open anything. It belongs to no shop.
func (s *Service) ForgetPINKeys(ctx context.Context) error {
	return s.db.Unscoped(ctx, "org.old_pin_keys", func(ctx context.Context, tx *db.Tx) error { return orgdb.New(tx).ForgetPinKeys(ctx) })
}

// SealKind is what somebody entered a PIN for. A till seals it too, so the texts never change.
type SealKind string

const (
	SealUnlock  SealKind = "unlock"
	SealApprove SealKind = "approve"
	SealDuty    SealKind = "duty"
	SealClock   SealKind = "clock"
	// SealDutyApprove is for who goes on duty with the PIN that approves a bill. It is bound to all that the two are.
	SealDutyApprove SealKind = "duty_approve"
)

func (k SealKind) isApproval() bool { return k == SealApprove || k == SealDutyApprove }
func (k SealKind) isDuty() bool     { return k == SealDuty || k == SealDutyApprove }

// SealedFor is the one thing that a sealed PIN is good for.
type SealedFor struct {
	Kind    SealKind
	Device  int64
	Event   string // event_id, a UUID in small letters
	Seq     *int64 // device_seq. Nil for an approval alone: it gets one after it was sealed
	Content []byte // only for an approval, which is worth nothing without it: SHA-256 of the very bytes that were approved
}

// whole reports whether f says everything that a PIN of its kind is sealed for.
func (f SealedFor) whole() bool {
	size := 0
	if f.Kind.isApproval() {
		size = sha256.Size
	}
	return uuidForm.MatchString(f.Event) && len(f.Content) == size
}

// bound is what the seal holds besides the PIN. No part can have a line break: OpenPIN asks whole first.
func (f SealedFor) bound() []byte {
	seq := ""
	if f.Seq != nil {
		seq = fmt.Sprint(*f.Seq)
	}
	out := fmt.Appendf(nil, "%s\n%d\n%s\n%s", f.Kind, f.Device, f.Event, seq)
	if f.Kind.isApproval() {
		out = fmt.Appendf(out, "\n%x", f.Content)
	}
	return out
}

// SealResult is how opening a sealed PIN ended.
type SealResult int

const (
	SealWrong  SealResult = iota // not sealed for this, or by no till of this program
	SealNoKey                    // nobody can tell: the key is gone, or was never here
	SealOpened                   // whether it is the PIN of the person is another question
)

var uuidForm = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

// OpenPIN opens a PIN that a device sealed without a server, with a key of the legal entity of the transaction. Never keep the PIN or
// write it to a log. Whatever a device sends has a result. The error is for a database that does not answer, and for a key that is
// damaged in it: then asking again does not help.
func OpenPIN(ctx context.Context, r db.Reader, key string, sealed []byte, f SealedFor) (pin string, how SealResult, err error) {
	if !uuidForm.MatchString(key) || !f.whole() || len(sealed) <= sealPoint {
		return "", SealWrong, nil
	}
	secret, err := orgdb.New(r).PinKeySecret(ctx, key)
	if err != nil {
		return "", SealNoKey, err
	} else if secret == nil {
		return "", SealNoKey, nil
	}
	private, err := sealKEM.NewPrivateKey(secret)
	if err != nil {
		return "", SealNoKey, fmt.Errorf("org: the key %s for PINs is damaged", key) // without the cause: it is about a secret
	}
	pin, how = openSeal(private, sealed, f)
	return pin, how, nil
}

func openSeal(private hpke.PrivateKey, sealed []byte, f SealedFor) (string, SealResult) {
	to, err := hpke.NewRecipient(sealed[:sealPoint], private, sealKDF, sealAEAD, []byte(sealInfo))
	if err != nil {
		return "", SealWrong
	}
	pin, err := to.Open(f.bound(), sealed[sealPoint:])
	if err != nil || !pinForm.Match(pin) {
		return "", SealWrong
	}
	return string(pin), SealOpened
}

// within is the last day when it is not after another day, and nil for a later one, also for no end.
func (l lastDay) within(day lastDay) *string {
	if l > day {
		return nil
	}
	return new(string(l))
}

func (o offlineUnlock) answer(device int64) orgapi.OfflineUnlock {
	at := o.key.At.Time
	expires := at.Add(offlineDays * 24 * time.Hour)
	// Everybody at the till may read this, and the list of staff needs a right. So nobody learns of an end that the till does not need.
	thai := time.FixedZone("", 7*60*60)
	last := lastDay(expires.In(thai).Format(time.DateOnly))
	posts := postsUntil(o.posts, o.here, at.In(thai).Format(time.DateOnly), string(last))
	out := orgapi.OfflineUnlock{DeviceId: device, IssuedAt: at, ExpiresAt: expires, Posts: &posts,
		Key: orgapi.PinKey{Id: o.key.ID, PublicKey: o.key.PublicKey}, People: []orgapi.OfflinePerson{}}
	for _, row := range o.people {
		p := personOf(orgdb.WorkingRow{Licensed: row.Licensed, Roles: row.Roles, LastDays: row.LastDays, Given: row.Given, Taken: row.Taken})
		one := orgapi.OfflinePerson{Id: row.ID, Name: row.Name, IdleSeconds: row.IdleSeconds, SalesScope: new(orgapi.SalesScope(row.SalesScope)), Roles: []orgapi.OfflineRole{}, Rights: []orgapi.OfflineRight{}}
		for _, r := range p.roles {
			one.Roles = append(one.Roles, orgapi.OfflineRole{Role: orgapi.Role(r.role), ValidUntil: lastDayOf(r.validUntil).within(last)})
		}
		held := p.rights()
		for _, r := range slices.Sorted(maps.Keys(held)) {
			one.Rights = append(one.Rights, orgapi.OfflineRight{Right: string(r), ValidUntil: held[r].within(last)})
		}
		if row.HintSalt != nil {
			one.PinCheck = &orgapi.PinCheck{Salt: row.HintSalt, Value: int32(row.Hint)}
		}
		out.People = append(out.People, one)
	}
	return out
}
