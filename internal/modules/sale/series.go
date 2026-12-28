package sale

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	mostSeries    = 10  // that one device gets in 24 hours
	seriesReach   = 100 // a series so far past all that the server knows may be one that it gave and forgot. One that is farther is a mistake
	longestSeries = 20  // letters. The database has the same limit
)

func (h handlers) GetBillSeries(ctx context.Context, r saleapi.GetBillSeriesRequestObject) (saleapi.GetBillSeriesResponseObject, error) {
	who := org.CallerOf(ctx).Actor
	name, isLast, err := h.s.series(ctx, who, r.Body.Store, r.Body.Held)
	if err != nil {
		return nil, err
	}
	return saleapi.GetBillSeries200JSONResponse{ShopId: who.Shop, DeviceId: who.Device, Series: name, IsLast: isLast}, nil
}

// series is the series of a store of the device of who. It keeps the one held, which the server may have forgotten, unless
// somebody else could have used it: a new one is always safe, and one that two stores have gives two bills the same number.
// isLast: a new bill of it is no reason to look (SeriesReplaced).
func (s *Service) series(ctx context.Context, who db.Actor, store [16]byte, held *string) (name string, isLast bool, err error) {
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) (err error) {
		q, id := saledb.New(tx), pgtype.UUID{Bytes: store, Valid: true}
		defer func() {
			if err == nil {
				var isReplaced bool
				isReplaced, err = q.IsSeriesReplaced(ctx, saledb.IsSeriesReplacedParams{Shop: who.Shop, Device: who.Device, Series: &name})
				isLast = !isReplaced
			}
		}()
		if err := q.LockDevice(ctx, saledb.LockDeviceParams{Shop: who.Shop, Device: who.Device}); err != nil {
			return err
		}
		if err := org.MustNotBeRevoked(ctx, tx); err != nil { // it may have waited since somebody looked
			return err
		}
		code, err := org.DeviceCode(ctx, tx)
		if err != nil {
			return err
		}
		its, err := q.SeriesOfStore(ctx, saledb.SeriesOfStoreParams{Shop: who.Shop, Device: who.Device, Store: id})
		if err != nil {
			return err
		}
		if held != nil && slices.ContainsFunc(its, func(one saledb.SeriesOfStoreRow) bool { return one.Name == *held }) {
			name = *held
			return nil
		}
		point, err := db.PointOf(ctx, tx)
		if err != nil {
			return err
		}
		if len(its) > 0 && its[0].Epoch != nil && *its[0].Epoch == point.Epoch { // it did not hear the answer. Nothing was forgotten since
			name = its[0].Name
			return nil
		}
		isRestored, err := org.HasDevicesFromBefore(ctx, tx, point)
		if err != nil {
			return err
		}
		n := heldOf(code, held)
		room, err := q.RoomForSeries(ctx, saledb.RoomForSeriesParams{Shop: who.Shop, Device: who.Device, Code: code, Epoch: point.Epoch, IsRestored: isRestored, Reach: seriesReach, Held: n, Most: mostSeries})
		if err != nil {
			return err
		}
		add := saledb.AddSeriesParams{N: n, Store: id}
		if n == 0 || room.IsUsed {
			if len(its) > 0 {
				name = its[0].Name
				return nil
			}
			add.N, add.Epoch = room.Next, &point.Epoch
		}
		if room.Hours > 0 {
			return problem.New(problem.Conflict, "series_used_up", fmt.Sprintf("เครื่องนี้ได้ชุดเลขบิลใหม่ครบ %d ชุดใน 24 ชั่วโมงแล้ว เพราะเปลี่ยนเบราว์เซอร์หรือล้างข้อมูลหลายครั้ง ขอได้อีกในราว %d ชั่วโมง ถ้าต้องขายตอนนี้ ให้เจ้าของเข้าใช้เบราว์เซอร์นี้เป็นเครื่องอื่น", mostSeries, room.Hours))
		}
		if add.Name = code; add.N > 1 {
			add.Name += strconv.Itoa(int(add.N))
		}
		name = add.Name
		return q.AddSeries(ctx, add)
	})
	return name, isLast, err
}

// heldOf is which series of the device with this code a store says that it has. 0: none, or it cannot be one of this device.
func heldOf(code string, held *string) int32 {
	if held == nil {
		return 0
	}
	digits, isOurs := strings.CutPrefix(*held, code)
	if isOurs && digits == "" {
		return 1
	}
	n, err := strconv.ParseInt(digits, 10, 32)
	if !isOurs || err != nil || n < 2 || strconv.FormatInt(n, 10) != digits {
		return 0
	}
	return int32(n)
}

var number = regexp.MustCompile(`^RX-\d{4}-\d\d-([A-Z]+\d*)-\d{6,15}$`)

// isOfSeries reports whether the number of a bill is one that the store with this series gives.
func isOfSeries(no, series string) bool {
	its := number.FindStringSubmatch(no)
	return its != nil && its[1] == series
}
