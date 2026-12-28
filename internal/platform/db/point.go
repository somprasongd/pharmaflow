package db

import (
	"context"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db/internal/accountdb"
)

// Point says which view of the data a transaction has, for who keeps a copy of it elsewhere and asks later what changed.
type Point struct {
	// Epoch is another one in every database that pg_restore or create database made, also from the same backup. Nobody has to
	// think of it. Not after the whole folder of PostgreSQL was put back as it was: nothing in it tells.
	Epoch string
	// Position never goes down within an epoch. Each transaction that this view does not show has this number
	// (pg_current_xact_id) or a higher one, also one that began before and ends later. So who takes all that was written by
	// those numbers next time leaves nothing out, and gets some of it twice.
	Position int64
	At       time.Time // the clock of the database
	// Installation is the same in every database that came from one backup or another of the same shop, and another one after
	// somebody installed the program anew.
	Installation string
}

// PointOf is for a transaction of Read, which keeps one view.
func PointOf(ctx context.Context, r Reader) (Point, error) {
	p, err := accountdb.New(r).ReadPoint(ctx)
	return Point{p.Epoch, p.Position, p.At.Time, p.Installation}, err
}
