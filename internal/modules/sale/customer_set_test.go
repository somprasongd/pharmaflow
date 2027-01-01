package sale

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func (s shop) customerSet(t *testing.T, who db.Actor, have *string, most int32) (out saleapi.CustomerSet) {
	t.Helper()
	if err := dbtest.Within(t, "the customers", func(ctx context.Context) (err error) {
		out, err = s.customers(ctx, who, have, most)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func customerKey(n int) string { return fmt.Sprintf("00000000-0000-4000-8000-%012d", n) }

// shortly is the last 3 digits of each key in it.
func shortly(set saleapi.CustomerSet) string {
	if set.Customers == nil {
		return "the same"
	}
	all := []string{}
	for _, one := range *set.Customers {
		all = append(all, one.Key.String()[33:])
	}
	return strings.Join(all, " ")
}

// fileOf is a file that was made in a shop so long ago.
func fileOf(n int, entity, shop int64, ago string) string {
	return fmt.Sprintf("insert into customer.customer (legal_entity_id, key, name, phone, created_shop_id, created_by, updated_by, created_at) values (%d, '%s', 'ลูกค้าสมมติ %03d', '080000%04d', %d, 1, 1, now() - interval '%s'); ", entity, customerKey(n), n, n, shop, ago)
}

// cameAgo is a bill of a shop so long ago, for a patient and for a buyer.
func cameAgo(t *testing.T, s shop, ago string, shop, entity, device int64, keys ...string) {
	t.Helper()
	day := s.rows(t, "select to_char((now() - interval '"+ago+"') at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')")
	s.run(t, listedFor(shop, entity, device, 1, "made up", day, keys...))
}

func TestCustomersForADevice(t *testing.T) {
	s := setup(t)
	locked := db.Actor{Shop: 1, Device: 1}
	s.run(t, "insert into org.shop (legal_entity_id, name) values (1, 'three'); insert into org.device (shop_id, code, name, created_by) values (3, 'A', 'x', 1)")
	s.run(t, fileOf(1, 1, 3, "3 years")+fileOf(2, 1, 3, "3 years")+fileOf(3, 1, 1, "3 years")+fileOf(4, 1, 1, "360 days")+fileOf(5, 1, 1, "370 days")+fileOf(6, 1, 3, "1 day")+fileOf(7, 2, 2, "1 day")+fileOf(8, 1, 3, "3 years"))
	cameAgo(t, s, "360 days", 1, 1, 1, customerKey(1), customerKey(2)) // who takes it, and who buys it
	cameAgo(t, s, "370 days", 1, 1, 1, customerKey(3))
	cameAgo(t, s, "1 day", 3, 1, 4, customerKey(8))                   // in another shop of the legal entity
	cameAgo(t, s, "1 day", 1, 1, 1, customerKey(7), customerKey(999)) // of another legal entity, and nobody
	all := s.customerSet(t, locked, nil, mostCustomers)
	equal(t, "CUS-02/S20 CUS-02/S21 who was here or was added here", shortly(all), "001 002 004")
	equal(t, "CUS-02/S20 only who they are", body((*all.Customers)[0]), `{"key":"`+customerKey(1)+`","name":"ลูกค้าสมมติ 001","phone":"0800000001"}`)
	equal(t, "CUS-02/S21 another shop of the legal entity", shortly(s.customerSet(t, db.Actor{Shop: 3, Device: 4}, nil, mostCustomers)), "006 008")
	equal(t, "CUS-02/S21 another legal entity", shortly(s.customerSet(t, branch, nil, mostCustomers)), "007")

	cameAgo(t, s, "2 days", 1, 1, 1, customerKey(1)) // once more: nothing in the list is another
	equal(t, "CUS-02/S22 the device has it", shortly(s.customerSet(t, locked, &all.Version, mostCustomers)), "the same")
	equal(t, "CUS-02/S22 another version", shortly(s.customerSet(t, locked, new("x"), mostCustomers)), "001 002 004")
	cameAgo(t, s, "1 day", 1, 1, 1, customerKey(3))
	back := s.customerSet(t, locked, &all.Version, mostCustomers)
	equal(t, "CUS-02/S20 somebody came back after a long time", shortly(back), "001 002 003 004")
	s.run(t, "update customer.customer set phone = null where key = '"+customerKey(1)+"'")
	changed := s.customerSet(t, locked, &back.Version, mostCustomers)
	if changed.Customers == nil || (*changed.Customers)[0].Phone != nil {
		t.Errorf("CUS-02/S22 a phone is not known any more: %s", body(changed))
	}
	equal(t, "CUS-02/S22 no more than that, who was here last", shortly(s.customerSet(t, locked, nil, 2)), "001 003")
}

func TestCustomersForADeviceAsksOnce(t *testing.T) {
	s := setup(t)
	conf, asked := s.app.Config(), &counter{}
	conf.ConnConfig.Tracer = asked
	pool, err := pgxpool.NewWithConfig(t.Context(), conf)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	s.Service = serving(db.New(pool))
	s.run(t, fileOf(1, 1, 1, "1 day"))
	s.customerSet(t, till, nil, mostCustomers) // the first use of a connection may ask more
	asked.n = 0
	s.customerSet(t, till, nil, mostCustomers)
	few, more := asked.n, ""
	for n := 2; n <= 30; n++ {
		more += fileOf(n, 1, 1, "1 day")
	}
	s.run(t, more)
	asked.n = 0
	if all := s.customerSet(t, till, nil, mostCustomers); len(*all.Customers) != 30 || asked.n != few {
		t.Errorf("CUS-02/S22 %d statements for %d customers, and %d for 1", asked.n, len(*all.Customers), few)
	}
}
