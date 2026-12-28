package files

import (
	"bytes"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"slices"
	"strings"
	"testing"
)

// All pictures here are made up by code.
func picture(kind int) image.Image {
	p := image.NewRGBA(image.Rect(0, 0, 320, 240))
	for i := range p.Pix {
		p.Pix[i] = byte((i*(kind+3)>>3 ^ i>>7) & 0xff)
	}
	for x := range 320 {
		p.Set(x, x%240, color.RGBA{255, 0, byte(kind & 0xff), 255})
	}
	return p
}

func jpegOf(t *testing.T, kind int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, picture(kind), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func pngOf(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, picture(0)); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// webpOf is one dot, written bit by bit as the format says:
// https://developers.google.com/speed/webp/docs/webp_lossless_bitstream_specification
func webpOf(*testing.T) []byte {
	var body []byte
	used := 0
	bits := func(value, count int) { // the lowest bit first
		for ; count > 0; value, count = value>>1, count-1 {
			if used%8 == 0 {
				body = append(body, 0)
			}
			if value&1 == 1 {
				body[used/8] |= 1 << (used % 8)
			}
			used++
		}
	}
	bits(0x2f, 8)
	bits(0, 14+14+1+3)                                    // width and height less one, no alpha, the version
	bits(0, 1+1+1)                                        // no transform, no cache of colours, one group of codes
	for _, value := range []int{0x80, 0x20, 0x40, 0xff} { // green, red, blue, alpha: one symbol of 8 bits, so the dot itself needs no bits
		bits(0b101, 3)
		bits(value, 8)
	}
	bits(0b0001, 4) // and distances, of which there are none
	return riff(chunkWebP("VP8L", string(body)))
}

var pdf = []byte("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n")

const taken = "13.7563N 100.5018E, phone of somebody"

// exif says where a made-up picture was taken, and which side is up.
func exif(order binary.AppendByteOrder, direction uint16) []byte {
	b := []byte("II")
	if order.String() == binary.BigEndian.String() {
		b = []byte("MM")
	}
	b = order.AppendUint32(order.AppendUint16(b, 42), 8)
	b = order.AppendUint16(b, 2)
	b = order.AppendUint32(order.AppendUint32(order.AppendUint16(order.AppendUint16(b, 0x010f), 2), u32(len(taken))), 38)
	b = order.AppendUint16(order.AppendUint16(order.AppendUint32(order.AppendUint16(order.AppendUint16(b, 0x0112), 3), 1), direction), 0)
	return append(order.AppendUint32(b, 0), taken...)
}

func u16(n int) uint16 {
	if n < 0 || n > math.MaxUint16 {
		panic("too long for this test")
	}
	return uint16(n)
}

func u32(n int) uint32 {
	if n < 0 || n > math.MaxUint32 {
		panic("too long for this test")
	}
	return uint32(n)
}

func segment(marker byte, body string) []byte {
	return append(binary.BigEndian.AppendUint16([]byte{0xff, marker}, u16(len(body)+2)), body...)
}

func chunkPNG(kind, body string) []byte {
	b := append(binary.BigEndian.AppendUint32(nil, u32(len(body))), kind+body...)
	return binary.BigEndian.AppendUint32(b, crc32.ChecksumIEEE(b[4:]))
}

func chunkWebP(kind, body string) []byte {
	b := append(binary.LittleEndian.AppendUint32([]byte(kind), u32(len(body))), body...)
	return append(b, make([]byte, len(body)%2)...)
}

func riff(chunks ...[]byte) []byte {
	all := slices.Concat(chunks...)
	return append(append(binary.LittleEndian.AppendUint32([]byte("RIFF"), u32(len(all)+4)), "WEBP"...), all...)
}

func large(flags string) []byte {
	return chunkWebP("VP8X", flags+"\x00\x00\x00\x00\x00\x00\x00\x00\x00")
}

func TestWhereAPictureWasTaken(t *testing.T) {
	plainJPEG, plainPNG, plainWebP := jpegOf(t, 7), pngOf(t), webpOf(t)[12:]
	header := len(pngStart) + 25
	for name, c := range map[string]struct {
		mime  string
		dirty []byte
	}{
		"JPEG": {"image/jpeg", slices.Concat(plainJPEG[:2], segment(0xe0, "JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x01\x01"+taken), segment(0xe0, "JFXX\x00"+taken), segment(0xe1, "Exif\x00\x00"+string(exif(binary.LittleEndian, 6))),
			segment(0xe1, "http://ns.adobe.com/xap/1.0/\x00"+taken), segment(0xe2, "MPF\x00"+taken), segment(0xed, taken), segment(0xfe, taken), plainJPEG[2:], []byte(taken), plainJPEG)},
		"JPEG of a camera that writes the other way": {"image/jpeg", slices.Concat(plainJPEG[:2], segment(0xe1, "Exif\x00\x00"+string(exif(binary.BigEndian, 6))), plainJPEG[2:])},
		"PNG": {"image/png", slices.Concat(plainPNG[:header], chunkPNG("eXIf", string(exif(binary.BigEndian, 6))), chunkPNG("tEXt", "Comment\x00"+taken),
			chunkPNG("iTXt", "XML:com.adobe.xmp\x00\x00\x00\x00\x00"+taken), chunkPNG("tIME", "\x07\xea\x0c\x19\x00\x00\x00"), plainPNG[header:], []byte(taken))},
		"WebP": {"image/webp", append(riff(large("\x0c"), plainWebP, chunkWebP("EXIF", string(exif(binary.LittleEndian, 6))), chunkWebP("XMP ", taken), chunkWebP("ABCD", taken)), taken...)},
	} {
		t.Run("files/S6 "+name, func(t *testing.T) {
			if !bytes.Contains(c.dirty, []byte(taken)) {
				t.Fatal("the picture of the test does not say where it was taken")
			}
			clean, mime, err := accept(bytes.NewReader(c.dirty))
			if err != nil || mime != c.mime {
				t.Fatal(mime, err)
			}
			for _, no := range []string{"13.7563", "100.5018", "somebody", "xap", "MPF", "tEXt", "tIME", "ABCD", "XMP"} {
				if bytes.Contains(clean, []byte(no)) {
					t.Errorf("%s is still in it", no)
				}
			}
			if !bytes.Contains(clean, []byte("MM\x00\x2a\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06")) {
				t.Error("it does not say any more which side is up")
			}
			switch mime {
			case "image/webp":
				if !bytes.Contains(clean, plainWebP) || clean[20] != webpExif || int(binary.LittleEndian.Uint32(clean[4:])) != len(clean)-8 {
					t.Errorf("another picture: %q", clean)
				}
			default:
				before, _, err := image.Decode(bytes.NewReader(c.dirty))
				if err != nil {
					t.Fatal(err)
				}
				after, _, err := image.Decode(bytes.NewReader(clean))
				if err != nil {
					t.Fatal(err)
				}
				for y := range 240 {
					for x := range 320 {
						if before.At(x, y) != after.At(x, y) {
							t.Fatal("another picture at", x, y)
						}
					}
				}
			}
			if again, _, err := accept(bytes.NewReader(clean)); err != nil || !bytes.Equal(again, clean) {
				t.Error("cleaning it again changes it:", err)
			}
		})
	}
	t.Run("files/S6 the colours and a direction that says nothing", func(t *testing.T) {
		colours, adobe := segment(0xe2, "ICC_PROFILE\x00\x01\x01colours"), segment(0xee, "Adobe\x00\x64\x00\x00\x00\x00\x01")
		in := slices.Concat(plainJPEG[:2], colours, adobe, segment(0xe1, "Exif\x00\x00"+string(exif(binary.LittleEndian, 1))), plainJPEG[2:])
		clean, _, err := accept(bytes.NewReader(in))
		if want := slices.Concat(plainJPEG[:2], colours, adobe, plainJPEG[2:]); err != nil || !bytes.Equal(clean, want) {
			t.Errorf("%d bytes, want %d: %v", len(clean), len(want), err)
		}
	})
}

func TestWhatIsAccepted(t *testing.T) {
	jpg, pic, webp := jpegOf(t, 8), pngOf(t), webpOf(t)
	hugeJPEG := bytes.Replace(jpg, []byte("\x00\xf0\x01\x40"), []byte("\xff\xff\xff\xff"), 1) // 240 x 320
	var wide bytes.Buffer
	if err := jpeg.Encode(&wide, image.NewGray(image.Rect(0, 0, maxProductSide+1, 1)), nil); err != nil {
		t.Fatal(err)
	}
	wideWebP := riff(chunkWebP("VP8X", "\x00\x00\x00\x00\x00\x00\x00\x40\x06\x00")) // 1601 high
	for kind, content := range map[string][]byte{"JPEG": wide.Bytes(), "WebP": wideWebP} {
		if _, _, err := acceptWithin(bytes.NewReader(content), limitsOf[ProductPicture]); !errors.Is(err, ErrProductSide) {
			t.Errorf("PRD-01/S52 a %s of more than 1600 points: %v", kind, err)
		}
	}
	hugePNG := slices.Concat([]byte(pngStart), chunkPNG("IHDR", "\x7f\xff\xff\xff\x7f\xff\xff\xff\x08\x06\x00\x00\x00"), chunkPNG("IDAT", ""), chunkPNG("IEND", ""))
	flipped := bytes.Clone(pic)
	flipped[len(pic)/2] ^= 1
	for name, c := range map[string]struct {
		in   []byte
		want error
	}{
		"empty":                           {nil, ErrType},
		"a web page":                      {[]byte("<!DOCTYPE html><script>alert(1)</script>"), ErrType},
		"a drawing with a script":         {[]byte("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"), ErrType},
		"a GIF":                           {[]byte("GIF89a\x01\x00\x01\x00\x00\x00\x00;"), ErrType},
		"a photo of an iPhone":            {[]byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic"), ErrType},
		"a program":                       {[]byte("MZ\x90\x00\x03"), ErrType},
		"a page that ends as a PDF":       {append([]byte("<html>"), pdf...), ErrType},
		"a sound":                         {[]byte("RIFF\x04\x00\x00\x00WAVE"), ErrType},
		"a PDF without its end":           {pdf[:40], ErrBroken},
		"a PNG with a wrong sum":          {flipped, ErrBroken},
		"a PNG without its picture":       {slices.Concat(pic[:33], chunkPNG("IEND", "")), ErrBroken},
		"a WebP without its picture":      {riff(large("\x00")), ErrBroken},
		"a moving WebP":                   {riff(large("\x02"), chunkWebP("ANIM", "123456")), ErrMoving},
		"a moving WebP that hides it":     {riff(large("\x00"), chunkWebP("ANMF", "123456")), ErrMoving},
		"a moving PNG":                    {slices.Concat(pic[:33], chunkPNG("acTL", "\x00\x00\x00\x02\x00\x00\x00\x00"), pic[33:]), ErrMoving},
		"a JPEG with too many dots":       {hugeJPEG, ErrPixels},
		"a PNG with too many dots":        {hugePNG, ErrPixels},
		"a WebP with too many dots":       {riff(chunkWebP("VP8X", "\x00\x00\x00\x00\xff\xff\xff\xff\xff\xff"), webp[12:]), ErrPixels},
		"10 MB and one byte":              {append(bytes.Repeat([]byte("%PDF-"), MaxSize/5), "%"...), ErrSize},
		"a JPEG that ends after its name": {[]byte("\xff\xd8\xff"), ErrBroken},
	} {
		t.Run("files/S5 "+name, func(t *testing.T) {
			s := Folder(t.TempDir())
			_, plain := s.Put(t.Context(), bytes.NewReader(c.in))
			_, key, secret := s.PutSecret(t.Context(), bytes.NewReader(c.in))
			if !errors.Is(plain, c.want) || !errors.Is(secret, c.want) || key.Bytes() != nil {
				t.Errorf("%v and %v, want %v", plain, secret, c.want)
			}
			if len(listed(t, s)) != 0 {
				t.Error("it is stored")
			}
		})
	}
	t.Run("files/S5 cut anywhere", func(t *testing.T) {
		for _, whole := range [][]byte{jpg, pic, webp} {
			for size := 0; size < len(whole); size += 1 + size/200 {
				if _, _, err := accept(bytes.NewReader(whole[:size])); !errors.Is(err, ErrBroken) && !errors.Is(err, ErrType) {
					t.Fatalf("%d of %d bytes: %v", size, len(whole), err)
				}
			}
		}
	})
	t.Run("files/S5 exactly 10 MB", func(t *testing.T) {
		in := slices.Concat([]byte("%PDF-"), bytes.Repeat([]byte(" "), MaxSize-10), []byte("%%EOF"))
		if out, mime, err := accept(bytes.NewReader(in)); err != nil || mime != "application/pdf" || len(out) != MaxSize {
			t.Error(mime, err)
		}
	})
	t.Run("files/S5 blanks that other programs leave", func(t *testing.T) {
		blanks := bytes.Repeat([]byte("\x00\r\n"), 1000)
		around := slices.Concat([]byte("\r\n"), pdf, blanks)
		if out, mime, err := accept(bytes.NewReader(around)); err != nil || mime != "application/pdf" || !bytes.Equal(out, around) {
			t.Error("a PDF:", mime, err)
		}
		first := 4 + int(binary.BigEndian.Uint16(jpg[4:])) // where the first segment ends
		between := slices.Concat(jpg[:first], make([]byte, 5), jpg[first:])
		if out, _, err := accept(bytes.NewReader(between)); err != nil || !bytes.Equal(out, jpg) {
			t.Error("a JPEG:", err)
		}
	})
	t.Run("files/S5 the largest pictures of phones", func(t *testing.T) {
		for size, want := range map[[2]int]error{{8064, 6048}: nil, {8192, 6144}: nil, {9248, 6944}: nil, {12000, 9000}: ErrPixels, {16320, 12240}: ErrPixels} {
			if err := sized(size[0], size[1]); !errors.Is(err, want) {
				t.Error(size, err)
			}
		}
	})
	t.Run("files/S5 a picture that says its direction many times", func(t *testing.T) {
		// The shortest way to say it is shorter than ours.
		short := "II*\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x06\x00\x00\x00"
		many := func(one []byte, room int) []byte { return bytes.Repeat(one, (MaxSize-room)/len(one)) }
		more := chunkWebP("EXIF", short)
		one, two := chunkPNG("eXIf", short), chunkPNG("IDAT", strings.Repeat("x", 1000))
		full := slices.Concat(pic[:33], one, chunkPNG("IDAT", strings.Repeat("x", MaxSize-33-len(one)-12-12)), chunkPNG("IEND", ""))
		if len(full) != MaxSize {
			t.Fatal(len(full))
		}
		for name, c := range map[string]struct {
			in   []byte
			want error
		}{
			"PNG":             {slices.Concat(pic[:33], many(one, 2000), two, chunkPNG("IEND", "")), nil},
			"WebP":            {riff(large("\x08"), webp[12:], many(more, 2000)), nil},
			"PNG up to 10 MB": {full, ErrSize},
		} {
			s := Folder(t.TempDir())
			file, err := s.Put(t.Context(), bytes.NewReader(c.in))
			if !errors.Is(err, c.want) {
				t.Errorf("%s: %v", name, err)
			}
			if err != nil {
				continue
			}
			if got, err := s.Open(t.Context(), file.Name); err != nil || bytes.Count(got, []byte("MM\x00\x2a")) != 1 {
				t.Errorf("%s: it is stored and does not open, or says it more than once: %v", name, err)
			}
		}
	})
	t.Run("files/S5 the sending side stops halfway", func(t *testing.T) {
		gone := errors.New("the connection is gone")
		if _, _, err := accept(broken{strings.NewReader("%PDF-1.7 %%EOF"), gone}); !errors.Is(err, gone) {
			t.Error(err)
		}
	})
}

type broken struct {
	first *strings.Reader
	then  error
}

func (b broken) Read(p []byte) (int, error) {
	if b.first.Len() == 0 {
		return 0, b.then
	}
	return b.first.Read(p)
}

// Whatever a phone sends, accept answers and does not stop the server.
func FuzzAccept(f *testing.F) {
	for _, in := range [][]byte{pdf, []byte("\xff\xd8\xff"), []byte(pngStart), riff(large("\x0c"), chunkWebP("EXIF", string(exif(binary.LittleEndian, 6)))),
		slices.Concat([]byte{0xff, 0xd8}, segment(0xe1, "Exif\x00\x00"+string(exif(binary.BigEndian, 6))), segment(0xc0, "\x08\x00\x01\x00\x01"), segment(0xda, ""), []byte{0, 0xff, 0xd9})} {
		f.Add(in)
	}
	f.Fuzz(func(t *testing.T, in []byte) {
		out, _, err := accept(bytes.NewReader(in))
		if err != nil {
			return
		}
		if again, _, err := accept(bytes.NewReader(out)); err != nil || !bytes.Equal(again, out) {
			t.Error("files/S6 cleaning it again changes it:", err)
		}
	})
}
