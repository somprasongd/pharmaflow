package helper

import (
	"errors"
	"fmt"
	"image"
	"math"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	spool  = windows.NewLazySystemDLL("winspool.drv")
	gdi    = windows.NewLazySystemDLL("gdi32.dll")
	enumP  = spool.NewProc("EnumPrintersW")
	openP  = spool.NewProc("OpenPrinterW")
	closeP = spool.NewProc("ClosePrinter")
	docP   = spool.NewProc("DocumentPropertiesW")
	startD = spool.NewProc("StartDocPrinterW")
	endD   = spool.NewProc("EndDocPrinter")
	startG = spool.NewProc("StartPagePrinter")
	endG   = spool.NewProc("EndPagePrinter")
	writeP = spool.NewProc("WritePrinter")

	createDC  = gdi.NewProc("CreateDCW")
	deleteDC  = gdi.NewProc("DeleteDC")
	devCaps   = gdi.NewProc("GetDeviceCaps")
	gStartDoc = gdi.NewProc("StartDocW")
	gEndDoc   = gdi.NewProc("EndDoc")
	gAbortDoc = gdi.NewProc("AbortDoc")
	gStartPg  = gdi.NewProc("StartPage")
	gEndPg    = gdi.NewProc("EndPage")
	stretch   = gdi.NewProc("StretchDIBits")
)

func ptr(s string) *uint16 { p, _ := windows.UTF16PtrFromString(s); return p }

func printers() ([]string, error) {
	const flags = 2 | 4 // local and connected
	type info4 struct {
		name, server *uint16
		attr         uint32
	}
	var need, n uint32
	enumP.Call(flags, 0, 4, 0, 0, uintptr(unsafe.Pointer(&need)), uintptr(unsafe.Pointer(&n)))
	if need == 0 {
		return []string{}, nil
	}
	buf := make([]uint64, need/8+1)
	r, _, err := enumP.Call(flags, 0, 4, uintptr(unsafe.Pointer(&buf[0])), uintptr(need), uintptr(unsafe.Pointer(&need)), uintptr(unsafe.Pointer(&n)))
	if r == 0 {
		return nil, err
	}
	out := []string{}
	for _, p := range unsafe.Slice((*info4)(unsafe.Pointer(&buf[0])), n) {
		out = append(out, windows.UTF16PtrToString(p.name))
	}
	return out, nil
}

func open(name string) (uintptr, error) {
	var h uintptr
	if r, _, err := openP.Call(uintptr(unsafe.Pointer(ptr(name))), uintptr(unsafe.Pointer(&h)), 0); r == 0 {
		return 0, fmt.Errorf("เปิดเครื่องพิมพ์ %q ไม่ได้: %w", name, err)
	}
	return h, nil
}

// rawPrint sends bytes past the driver. With file set, Windows writes them there instead of to the port.
func rawPrint(printer, title string, data []byte, file string) error {
	h, err := open(printer)
	if err != nil {
		return err
	}
	defer closeP.Call(h)
	d := struct{ name, out, typ *uint16 }{name: ptr(title), typ: ptr("RAW")}
	if file != "" {
		d.out = ptr(file)
	}
	if r, _, err := startD.Call(h, 1, uintptr(unsafe.Pointer(&d))); r == 0 {
		return fmt.Errorf("StartDocPrinter: %w", err)
	}
	defer endD.Call(h)
	if r, _, err := startG.Call(h); r == 0 {
		return fmt.Errorf("StartPagePrinter: %w", err)
	}
	defer endG.Call(h)
	var n uint32
	if r, _, err := writeP.Call(h, uintptr(unsafe.Pointer(&data[0])), uintptr(len(data)), uintptr(unsafe.Pointer(&n))); r == 0 || int(n) != len(data) {
		return fmt.Errorf("WritePrinter wrote %d of %d: %w", n, len(data), err)
	}
	return nil
}

type PageInfo struct {
	DpiX, DpiY      int
	PageW, PageH    float64 // millimetres, as the driver reports them
	PrintW, PrintH  float64
	SizeMatchesPage bool
}

// printImage prints one image at its exact size in millimetres through the normal Windows driver,
// so any label printer that has a driver works.
func printImage(printer string, img image.Image, wmm, hmm float64, file string) (*PageInfo, error) {
	if wmm < 20 || hmm < 10 || wmm > 210 || hmm > 300 {
		return nil, errors.New("ขนาดฉลากไม่ถูกต้อง")
	}
	h, err := open(printer)
	if err != nil {
		return nil, err
	}
	defer closeP.Call(h)
	// Ask the driver for its settings, then request the label size. Offsets are those of DEVMODEW.
	size, _, _ := docP.Call(0, h, uintptr(unsafe.Pointer(ptr(printer))), 0, 0, 0)
	if int32(size) <= 0 {
		return nil, errors.New("อ่านค่าเครื่องพิมพ์ไม่ได้")
	}
	dm := make([]uint64, int(size)/8+1)
	const outBuf, inBuf = 2, 8
	if r, _, _ := docP.Call(0, h, uintptr(unsafe.Pointer(ptr(printer))), uintptr(unsafe.Pointer(&dm[0])), 0, outBuf); int32(r) < 0 {
		return nil, errors.New("อ่านค่าเครื่องพิมพ์ไม่ได้")
	}
	b := unsafe.Slice((*byte)(unsafe.Pointer(&dm[0])), len(dm)*8)
	i16 := func(off int, v int16) { *(*int16)(unsafe.Pointer(&b[off])) = v }
	*(*uint32)(unsafe.Pointer(&b[72])) |= 1 | 2 | 4 | 8 // orientation, paper size, length, width
	i16(76, 1)                                          // portrait
	i16(78, 256)                                        // DMPAPER_USER
	i16(80, int16(math.Round(hmm*10)))
	i16(82, int16(math.Round(wmm*10)))
	docP.Call(0, h, uintptr(unsafe.Pointer(ptr(printer))), uintptr(unsafe.Pointer(&dm[0])), uintptr(unsafe.Pointer(&dm[0])), inBuf|outBuf)

	dc, _, err := createDC.Call(0, uintptr(unsafe.Pointer(ptr(printer))), 0, uintptr(unsafe.Pointer(&dm[0])))
	if dc == 0 {
		return nil, fmt.Errorf("CreateDC: %w", err)
	}
	defer deleteDC.Call(dc)
	caps := func(i uintptr) float64 { r, _, _ := devCaps.Call(dc, i); return float64(int32(r)) }
	dx, dy := caps(88), caps(90) // LOGPIXELSX, LOGPIXELSY
	info := &PageInfo{DpiX: int(dx), DpiY: int(dy), PageW: caps(110) / dx * 25.4, PageH: caps(111) / dy * 25.4, PrintW: caps(8) / dx * 25.4, PrintH: caps(10) / dy * 25.4}
	info.SizeMatchesPage = math.Abs(info.PageW-wmm) < 1.5 && math.Abs(info.PageH-hmm) < 1.5

	di := struct {
		size           int32
		name, out, typ *uint16
		kind           uint32
	}{name: ptr("PharmaFlow label")}
	di.size = int32(unsafe.Sizeof(di))
	if file != "" {
		di.out = ptr(file)
	}
	if r, _, err := gStartDoc.Call(dc, uintptr(unsafe.Pointer(&di))); int32(r) <= 0 {
		return nil, fmt.Errorf("StartDoc: %w", err)
	}
	fail := func(what string, err error) (*PageInfo, error) {
		gAbortDoc.Call(dc)
		return nil, fmt.Errorf("%s: %w", what, err)
	}
	if r, _, err := gStartPg.Call(dc); int32(r) <= 0 {
		return fail("StartPage", err)
	}
	w, ht := img.Bounds().Dx(), img.Bounds().Dy()
	stride := (w + 31) / 32 * 4
	bits := make([]byte, stride*ht) // 1 bit per pixel, 1 = white
	for y := range ht {
		for x := range w {
			r, _, _, _ := img.At(img.Bounds().Min.X+x, img.Bounds().Min.Y+y).RGBA()
			if r >= 0x8000 {
				bits[y*stride+x/8] |= 0x80 >> (x % 8)
			}
		}
	}
	bmi := struct {
		size            uint32
		w, h            int32
		planes, bpp     uint16
		comp, sz        uint32
		xppm, yppm      int32
		used, important uint32
		black, white    uint32
	}{40, int32(w), -int32(ht), 1, 1, 0, uint32(len(bits)), 0, 0, 2, 2, 0, 0xFFFFFF}
	px := func(mm, dpi float64) uintptr { return uintptr(math.Round(mm / 25.4 * dpi)) }
	const srcCopy = 0x00CC0020
	if r, _, err := stretch.Call(dc, 0, 0, px(wmm, dx), px(hmm, dy), 0, 0, uintptr(w), uintptr(ht),
		uintptr(unsafe.Pointer(&bits[0])), uintptr(unsafe.Pointer(&bmi)), 0, srcCopy); int32(r) <= 0 {
		return fail("StretchDIBits", err)
	}
	if r, _, err := gEndPg.Call(dc); int32(r) <= 0 {
		return fail("EndPage", err)
	}
	if r, _, err := gEndDoc.Call(dc); int32(r) <= 0 {
		return nil, fmt.Errorf("EndDoc: %w", err)
	}
	return info, nil
}
