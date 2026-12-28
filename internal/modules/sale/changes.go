package sale

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

func (h handlers) GetSaleSetChanges(ctx context.Context, r saleapi.GetSaleSetChangesRequestObject) (saleapi.GetSaleSetChangesResponseObject, error) {
	out, err := h.s.changes(ctx, org.CallerOf(ctx).Actor, r.Body.Products)
	if err != nil {
		return nil, err
	}
	return saleapi.GetSaleSetChanges200JSONResponse(out), nil
}

// changes is what makes the set of now out of the products that the device says it has, with their lots.
func (s *Service) changes(ctx context.Context, who db.Actor, kept []saleapi.KeptProduct) (out saleapi.SaleSetChanges, err error) {
	had := make(map[int64]string, len(kept))
	for i, one := range kept {
		if _, isTwice := had[one.Id]; isTwice || one.Id < 1 {
			return out, problem.Wrong(problem.Field{Name: fmt.Sprintf("products.%d.id", i), Message: "เลขสินค้านี้ซ้ำหรือใช้ไม่ได้"})
		}
		had[one.Id] = one.Fingerprint
	}
	all, err := s.set(ctx, who)
	if err != nil {
		return out, err
	}
	out = saleapi.SaleSetChanges{ShopId: all.ShopId, DeviceId: all.DeviceId, Epoch: all.Epoch, Installation: all.Installation, DeviceAddedAt: all.DeviceAddedAt, Position: all.Position, ServerTime: all.ServerTime, ProductCount: all.ProductCount, LotCount: all.LotCount,
		Settings: all.Settings, Shop: all.Shop, Products: []saleapi.ProductInSet{}, Lots: []saleapi.LotInSet{}}
	isSent := map[int64]bool{}
	for _, p := range all.Products {
		if had[p.Id] != p.Fingerprint {
			out.Products, isSent[p.Id] = append(out.Products, p), true
		}
		delete(had, p.Id)
	}
	for _, l := range all.Lots {
		if isSent[l.ProductId] {
			out.Lots = append(out.Lots, l)
		}
	}
	out.GoneProducts = slices.AppendSeq([]int64{}, maps.Keys(had))
	slices.Sort(out.GoneProducts)
	return out, nil
}

// fingerprint is another text for everything that the set says about a product and its lots. A new field changes it too.
func fingerprint(p saleapi.ProductInSet, lots []saleapi.LotInSet) (string, error) {
	p.Fingerprint = ""
	return printOf([]any{p, lots})
}

func printOf(x any) (string, error) {
	plain, err := json.Marshal(x)
	sum := sha256.Sum256(plain)
	return base64.RawURLEncoding.EncodeToString(sum[:12]), err
}

// mostWaiting is how many requests of one device wait for the one before them, as from several tabs. Each may hold its list
// in memory.
const mostWaiting = 4

// turns lets one set at a time be made for a device, whatever it asks for. Who waits has no connection to the database yet.
type turns struct {
	wait time.Duration
	mu   sync.Mutex
	of   map[int64]*turn
}

type turn struct {
	taken  chan struct{} // holds one
	asking int           // who has it, and who waits
}

// take waits for the turn of a device. end gives it to the next one.
func (t *turns) take(ctx context.Context, device int64) (end func(), err error) {
	busy := problem.New(problem.TooMany, "sale_set_busy", "เครื่องนี้กำลังขอข้อมูลขายอยู่ ลองใหม่ในอีกสักครู่")
	busy.Wait = 5 * time.Second
	t.mu.Lock()
	its := t.of[device]
	if its == nil {
		its = &turn{taken: make(chan struct{}, 1)}
		if t.of == nil {
			t.of = map[int64]*turn{}
		}
		t.of[device] = its
	}
	if its.asking > mostWaiting {
		t.mu.Unlock()
		return nil, busy
	}
	its.asking++
	t.mu.Unlock()
	leave := func() {
		t.mu.Lock()
		defer t.mu.Unlock()
		if its.asking--; its.asking == 0 {
			delete(t.of, device)
		}
	}
	select {
	case its.taken <- struct{}{}:
		return func() { <-its.taken; leave() }, nil
	case <-ctx.Done():
	case <-time.After(t.wait):
	}
	leave()
	return nil, busy
}

func (t *turns) asking(device int64) int {
	t.mu.Lock()
	defer t.mu.Unlock()
	if its := t.of[device]; its != nil {
		return its.asking
	}
	return 0
}
