// Package sync takes what the terminals queued, each event once.
package sync

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"

	"spike/db"
)

type Receiver func(ctx context.Context, tx *db.Tx, payload []byte) error

type Service struct {
	DB        *db.DB
	Receivers map[string]Receiver
}

var ErrChanged = errors.New("sync: same event id, other content")

// Accept returns "new", "again" or "review". The event and its effect commit together.
func (s *Service) Accept(ctx context.Context, who db.Actor, id, kind string, payload []byte) (string, error) {
	sum := sha256.Sum256(payload)
	state := "new"
	err := s.DB.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		state = "new"
		tag, err := tx.Exec(ctx, `insert into app.sync_event(event_id,shop_id,sha,status) values($1,$2,$3,'done') on conflict do nothing`, id, who.Shop, sum[:])
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			var old []byte
			if err := tx.QueryRow(ctx, `select sha from app.sync_event where event_id=$1`, id).Scan(&old); err != nil {
				return err
			}
			if !bytes.Equal(old, sum[:]) {
				return ErrChanged
			}
			state = "again"
			return nil
		}
		return s.Receivers[kind](ctx, tx, payload)
	})
	if err == nil || errors.Is(err, ErrChanged) {
		return state, err
	}
	// The effect is gone. Keep the bill itself for a person to look at.
	return "review", s.DB.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		_, e := tx.Exec(ctx, `insert into app.sync_event(event_id,shop_id,sha,status,payload,note) values($1,$2,$3,'review',$4,$5)`, id, who.Shop, sum[:], payload, err.Error())
		return e
	})
}
