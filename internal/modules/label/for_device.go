package label

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

func (h handlers) GetLabelSet(ctx context.Context, r labelapi.GetLabelSetRequestObject) (labelapi.GetLabelSetResponseObject, error) {
	out, err := h.s.forDevice(ctx, org.CallerOf(ctx).Actor, r.Params.HaveTexts, r.Params.HaveProducts)
	return labelapi.GetLabelSet200JSONResponse(out), err
}

// forDevice is the labels that the device of who may need without the server, in one view of the data. haveTexts and haveProducts: the versions
// that it keeps. A device that asks twice at once is refused and does not wait, unlike for the set to sell with.
func (s *Service) forDevice(ctx context.Context, who db.Actor, haveTexts, haveProducts *string) (out labelapi.LabelSet, err error) {
	if _, isAsking := s.asking.LoadOrStore(who.Device, true); isAsking {
		return out, &problem.Problem{Kind: problem.TooMany, Code: "labels_busy", Message: "เครื่องนี้กำลังขอข้อมูลฉลากอยู่ ลองใหม่ในอีกสักครู่", Wait: 5 * time.Second}
	}
	defer s.asking.Delete(who.Device)
	err = s.db.Read(ctx, db.Actor{Shop: who.Shop, Device: who.Device, Job: "label-set"}, func(ctx context.Context, r db.Reader) error {
		out = labelapi.LabelSet{ShopId: who.Shop, DeviceId: who.Device} // it may run again
		if err := org.MustNotBeRevoked(ctx, r); err != nil {            // it may be since somebody looked
			return err
		}
		all, err := s.drugs.Labels(ctx, r, true)
		if err != nil {
			return err
		}
		texts := make([]labelapi.DrugLabel, 0, len(all))
		for _, l := range all {
			texts = append(texts, shown(l))
		}
		products, err := s.ofProducts(ctx, r)
		if err != nil {
			return err
		}
		if out.TextsVersion, out.Texts, err = unlessKept(texts, haveTexts); err != nil {
			return err
		}
		out.ProductsVersion, out.Products, err = unlessKept(products, haveProducts)
		return err
	})
	return out, err
}

// ofProducts says of every product that the shop sells what ofProduct says of one, with codes.
func (s *Service) ofProducts(ctx context.Context, r db.Reader) ([]labelapi.LabelsOfProduct, error) {
	goods, err := s.goods.ListToLabel(ctx, r, nil)
	if err != nil {
		return nil, err
	}
	keys, err := catalog.LabelKeys(ctx, r)
	if err != nil {
		return nil, err
	}
	formulas := make([]drugref.Formula, len(goods)) // an empty one finds nothing
	for n, its := range goods {
		if cannotLook(its) == "" {
			formulas[n] = drugref.Formula{Form: *its.Form, Route: *its.Route, Ingredients: its.Ingredients}
		}
	}
	found, err := s.drugs.MatchLabels(ctx, r, formulas)
	all := make([]labelapi.LabelsOfProduct, 0, len(goods))
	for n, f := range found {
		one := labelapi.LabelsOfProduct{Id: goods[n].ID, LabelKey: keys[goods[n].ID], Labels: append([]string{}, f.Exact...), ToChoose: append([]string{}, f.ToChoose...)}
		if why := cmp.Or(cannotLook(goods[n]), labelapi.NoLabel(f.Why)); why != "" {
			one.NoneBecause = &why
		}
		all = append(all, one)
	}
	return all, err
}

// unlessKept is the version of a part, and the part if the device has another one. It comes from what is sent, so nobody who changes something has to think of it.
func unlessKept[T any](part T, have *string) (version string, _ *T, err error) {
	plain, err := json.Marshal(part)
	sum := sha256.Sum256(plain)
	if version = base64.RawURLEncoding.EncodeToString(sum[:12]); have != nil && *have == version {
		return version, nil, err
	}
	return version, &part, err
}
