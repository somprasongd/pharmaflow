package sale

import (
	"context"

	"github.com/oapi-codegen/runtime/types"

	"github.com/somprasongd/pharmaflow/internal/modules/cash"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/label"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

type handlers struct{ s *Service }

func (h handlers) GetSaleSet(ctx context.Context, _ saleapi.GetSaleSetRequestObject) (saleapi.GetSaleSetResponseObject, error) {
	out, err := h.s.set(ctx, org.CallerOf(ctx).Actor)
	if err != nil {
		return nil, err
	}
	return saleapi.GetSaleSet200JSONResponse(out), nil
}

// set is all that the device of who needs to sell without the server, in one view of the data. Of who only the shop and the
// device count: nobody has to stand there. What each thing means is for the modules that the rules belong to.
func (s *Service) set(ctx context.Context, who db.Actor) (out saleapi.SaleSet, err error) {
	out = saleapi.SaleSet{ShopId: who.Shop, DeviceId: who.Device, Products: []saleapi.ProductInSet{}, Lots: []saleapi.LotInSet{}, Settings: saleapi.SettingsInSet{PayChannels: []saleapi.PayChannelInSet{}}}
	err = s.inTurn(ctx, who, func(ctx context.Context, r db.Reader) error {
		point, err := db.PointOf(ctx, r)
		if err != nil {
			return err
		}
		out.Epoch, out.Position, out.ServerTime, out.Installation = point.Epoch, point.Position, point.At, point.Installation
		added, err := org.DeviceAddedAt(ctx, r)
		if err != nil {
			return err
		}
		out.DeviceAddedAt = added.UnixMicro()
		open, err := org.OpenTopics(ctx, r)
		if err != nil {
			return err
		}
		out.Settings.DrugBulkPrice, out.Settings.DrugItemDiscount, out.Settings.DrugBillDiscount = open[org.DrugBulkPrice], open[org.DrugItemDiscount], open[org.DrugBillDiscount]
		settings, err := org.SaleSettingsOf(ctx, r)
		if err != nil {
			return err
		}
		out.Settings.CashRounding, out.Settings.ShowPictures = settings.CashRounding, settings.ShowsPictures
		out.Settings.BlocksOverCeiling, out.Settings.AsksPinAgain = settings.BlocksOverCeiling, settings.AsksPinAgain
		out.Settings.TakesPrescriptions, out.Settings.TakesPrescriptionPictures = true, true
		channels, err := org.PayChannelsOf(ctx, r)
		if err != nil {
			return err
		}
		for _, c := range channels {
			out.Settings.PayChannels = append(out.Settings.PayChannels, saleapi.PayChannelInSet{Name: c.Name, Method: c.Method, NeedsReference: c.NeedsReference, PromptpayId: c.PromptpayID})
		}
		cutoffs, err := cash.CutoffsOf(ctx, r)
		if err != nil {
			return err
		}
		if cutoffs != nil {
			out.Settings.Cutoffs = &saleapi.CutoffsInSet{Mode: cutoffs.Mode, Times: []saleapi.CutoffInSet{}}
			for _, t := range cutoffs.Times {
				out.Settings.Cutoffs.Times = append(out.Settings.Cutoffs.Times, saleapi.CutoffInSet{Minute: int32(t.Minute), Weekdays: t.Weekdays(), Since: t.Since})
			}
		}
		its, err := org.PrintedOf(ctx, r)
		if err != nil {
			return err
		}
		out.Shop = saleapi.ShopInSet{Name: its.Name, LegalName: its.LegalName, AddressShort: its.AddressShort, TaxAddress: its.TaxAddress, Phone: its.Phone, LicenseNo: its.LicenseNo,
			TaxId: its.TaxID, TaxBranch: its.TaxBranch, VatRegistered: its.VATRegistered, VatRate: its.VATRate}
		products, err := catalog.AllForDevice(ctx, r, point.At)
		if err != nil {
			return err
		}
		keys, err := label.Keys(ctx, r)
		if err != nil {
			return err
		}
		sold := []int64{}
		for _, p := range products {
			one := productInSet(p)
			if out.Settings.ShowPictures {
				one.PictureId = p.Picture
			}
			if p.IsSold {
				one.LabelKey, sold = new(keys[p.ID]), append(sold, p.ID)
			}
			out.Products = append(out.Products, one)
		}
		lots, err := stock.LotsForDevice(ctx, r, sold)
		if err != nil {
			return err
		}
		lotsOf := map[int64][]saleapi.LotInSet{}
		for _, l := range lots {
			one := saleapi.LotInSet{Id: l.ID, ProductId: l.Product, LotNo: l.LotNo, ExpiresOn: l.Expires, Sellable: l.Sellable, Quarantined: l.Quarantined, ToDestroy: l.ToDestroy}
			out.Lots, lotsOf[l.Product] = append(out.Lots, one), append(lotsOf[l.Product], one)
		}
		for i := range out.Products {
			if out.Products[i].Fingerprint, err = fingerprint(out.Products[i], lotsOf[out.Products[i].Id]); err != nil {
				return err
			}
		}
		out.ProductCount, out.LotCount = int64(len(out.Products)), int64(len(out.Lots))
		return nil
	})
	return out, err
}

// inTurn reads for the device of who in one view of the data, after what that device asked for before.
func (s *Service) inTurn(ctx context.Context, who db.Actor, read func(context.Context, db.Reader) error) error {
	return s.inTurnOf(ctx, &s.sets, who, read)
}

func (s *Service) inTurnOf(ctx context.Context, its *turns, who db.Actor, read func(context.Context, db.Reader) error) error {
	end, err := its.take(ctx, who.Device)
	if err != nil {
		return err
	}
	defer end()
	return s.db.Read(ctx, db.Actor{Shop: who.Shop, Device: who.Device, Job: "sale-set"}, func(ctx context.Context, r db.Reader) error {
		if err := org.MustNotBeRevoked(ctx, r); err != nil { // it may have waited since somebody looked
			return err
		}
		return read(ctx, r)
	})
}

func productInSet(p catalog.ForDevice) saleapi.ProductInSet {
	one := saleapi.ProductInSet{Id: p.ID, TradeName: p.TradeName, NameTh: p.NameTh, GenericName: p.Generic, OtherNames: append([]string{}, p.InIt...), StrengthText: p.Strength, DosageForm: p.DosageForm, BottleMl: p.BottleMl, TillId: (*types.UUID)(p.TillID),
		CannotSellBecause: []saleapi.CannotSell{}, Units: []saleapi.UnitInSet{}}
	one.Product.Kind, one.Product.LegalClass, one.Product.HasIngredient = p.Kind, p.LegalClass, p.HasIngredient
	one.Product.NeedsPharmacist, one.Product.NamedLikeDrug = p.NeedsPharmacist, p.NamedLikeDrug
	if p.IsQuick {
		one.IsQuick = &p.IsQuick
	}
	if len(p.Replaces) > 0 { // else the field is not there, and no fingerprint changes
		all := make([]saleapi.ReplacedInSet, len(p.Replaces))
		for i, r := range p.Replaces {
			all[i] = saleapi.ReplacedInSet{ProductId: r.Product, TillId: (*types.UUID)(r.TillID), UnitId: r.Unit, Factor: r.Factor}
		}
		one.Replaces = &all
	}
	for _, why := range p.CannotSell {
		one.CannotSellBecause = append(one.CannotSellBecause, saleapi.CannotSell(why))
	}
	for _, u := range p.Units {
		unit := saleapi.UnitInSet{Id: u.ID, Name: u.Name, Factor: u.Factor, RetiredAt: u.RetiredAt, Barcodes: []saleapi.BarcodeInSet{}, Prices: []saleapi.PriceInSet{}}
		for _, b := range u.Barcodes {
			unit.Barcodes = append(unit.Barcodes, saleapi.BarcodeInSet(b))
		}
		for _, price := range u.Prices {
			unit.Prices = append(unit.Prices, saleapi.PriceInSet{Kind: saleapi.PriceType(price.Type), MinQty: price.MinQty, Satang: price.Satang, IsTotal: price.IsTotal, IsCancelled: price.IsCancelled, StartsAt: price.StartsAt})
		}
		one.Units = append(one.Units, unit)
	}
	return one
}
