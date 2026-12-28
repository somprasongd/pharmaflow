package files

import (
	"bytes"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"io"
	"slices"
)

const (
	// MaxSize is enough for a few scanned pages, and a picture that the sending device made smaller is far below it.
	// A whole file is held in memory while it is stored or opened.
	MaxSize = 10 << 20
	// maxPixels lets the largest pictures of phones through that fit in MaxSize: 8192 x 6144 of a camera of 50 million
	// pixels and 9248 x 6944 of one of 64. A small file can claim to be a picture that no phone can open.
	maxPixels = 65_000_000
	// A till keeps the pictures of all products of its shop, so each is small. The page that sends one makes it far smaller.
	maxProductSize = 1 << 20
	maxProductSide = 1600
)

// limits is how large a file may be. side: the longer one of a picture in points, 0 for any.
type limits struct {
	bytes, side int
	tooLarge    error // more bytes than that
}

var anyFile = limits{MaxSize, 0, ErrSize}

// limitsOf has the kinds that have to be smaller than anyFile.
var limitsOf = map[Kind]limits{ProductPicture: {maxProductSize, maxProductSide, ErrProductSize}}

// Why a file is not accepted.
var (
	ErrSize        = errors.New("ไฟล์ใหญ่เกิน 10 MB")
	ErrPixels      = errors.New("รูปใหญ่เกิน 65 ล้านจุด")
	ErrProductSize = errors.New("รูปสินค้าใหญ่เกิน 1 MB")
	ErrProductSide = errors.New("รูปสินค้ามีด้านยาวเกิน 1,600 จุด")
	ErrType        = errors.New("รับเฉพาะรูป JPEG, PNG, WebP และไฟล์ PDF")
	ErrBroken      = errors.New("ไฟล์ไม่ครบหรือเสีย")
	ErrMoving      = errors.New("รับเฉพาะภาพนิ่ง")
)

// pictureOf says which picture begins like this, and what takes out of it what nobody needs. An empty mime: none.
func pictureOf(content []byte) (mime string, clean func([]byte, limits) ([]byte, error)) {
	switch {
	case bytes.HasPrefix(content, []byte("\xff\xd8\xff")):
		return "image/jpeg", cleanJPEG
	case bytes.HasPrefix(content, []byte(pngStart)):
		return "image/png", cleanPNG
	case len(content) >= 12 && string(content[:4]) == "RIFF" && string(content[8:12]) == "WEBP":
		return "image/webp", cleanWebP
	}
	return "", nil
}

// accept reads a file and says what it is from its content. A picture loses everything that is not needed to show it,
// such as the place where it was taken; the picture itself is not touched. A PDF stays as it is, and it can hold a
// script: docs/design/08-tech-stack.md section 11 says how to send it to a browser.
func accept(from io.Reader) (content []byte, mime string, err error) {
	return acceptWithin(from, anyFile)
}

func acceptWithin(from io.Reader, most limits) (content []byte, mime string, err error) {
	content, err = io.ReadAll(io.LimitReader(from, int64(most.bytes)+1))
	if err != nil {
		return nil, "", err
	}
	if len(content) > most.bytes {
		return nil, "", most.tooLarge
	}
	mime, clean := pictureOf(content)
	if mime == "" {
		if !isPDF(content) {
			return nil, "", ErrType
		}
		mime, clean = "application/pdf", wholePDF
	}
	content, err = clean(content, most)
	if err != nil {
		return nil, "", err
	}
	if len(content) > most.bytes { // a direction can be written longer than it was
		return nil, "", most.tooLarge
	}
	return content, mime, nil
}

// blank is what some programs leave before and after a PDF.
const blank = "\x00\t\n\f\r "

func isPDF(content []byte) bool {
	return bytes.HasPrefix(bytes.TrimLeft(content, blank), []byte("%PDF-"))
}

func wholePDF(in []byte, _ limits) ([]byte, error) {
	written := bytes.TrimRight(in, blank)
	if !bytes.Contains(written[max(0, len(written)-1024):], []byte("%%EOF")) {
		return nil, ErrBroken
	}
	return in, nil
}

func sized(width, height int) error {
	switch {
	case width <= 0 || height <= 0:
		return ErrBroken
	case width > maxPixels/height:
		return ErrPixels
	}
	return nil
}

func (l limits) sized(width, height int) error {
	if err := sized(width, height); err != nil {
		return err
	}
	if l.side > 0 && max(width, height) > l.side {
		return ErrProductSide
	}
	return nil
}

// cleanJPEG keeps the segments that a decoder needs, the colours and the direction, up to the end of the first
// picture. Phones put more pictures and even films behind it.
func cleanJPEG(in []byte, most limits) ([]byte, error) {
	out := append(make([]byte, 0, len(in)), in[:2]...)
	var turned, sizeKnown, drawn bool
	for at := 2; ; {
		for at < len(in) && in[at] == 0 { // some cameras leave these between segments
			at++
		}
		if at >= len(in) || in[at] != 0xff {
			return nil, ErrBroken
		}
		for at < len(in) && in[at] == 0xff { // there may be more than one
			at++
		}
		if at >= len(in) {
			return nil, ErrBroken
		}
		marker := in[at]
		at++
		if marker == 0xd9 { // the end
			if !sizeKnown || !drawn {
				return nil, ErrBroken
			}
			return append(out, 0xff, marker), nil
		}
		if len(in)-at < 2 {
			return nil, ErrBroken
		}
		size := int(binary.BigEndian.Uint16(in[at:]))
		if marker < 0xc0 || marker >= 0xd0 && marker <= 0xd8 || size < 2 || size > len(in)-at {
			return nil, ErrBroken
		}
		segment := in[at : at+size]
		at += size
		body := segment[2:]
		keep := marker < 0xe0 // tables, sizes and the picture itself
		switch {
		case marker == 0xe0:
			keep = bytes.HasPrefix(body, []byte("JFIF\x00")) && len(body) == 14 // without a small copy of the picture
		case marker == 0xe1 && !turned:
			if exif, ok := bytes.CutPrefix(body, []byte("Exif\x00\x00")); ok {
				if direction := onlyDirection(exif); direction != nil {
					turned = true
					out = append(out, 0xff, marker, 0, 8+directionSize)
					out = append(append(out, "Exif\x00\x00"...), direction...)
				}
			}
		case marker == 0xe2:
			keep = bytes.HasPrefix(body, []byte("ICC_PROFILE\x00"))
		case marker == 0xee:
			keep = bytes.HasPrefix(body, []byte("Adobe")) && len(body) == 12
		case marker <= 0xcf && marker != 0xc4 && marker != 0xc8 && marker != 0xcc:
			if len(body) < 5 {
				return nil, ErrBroken
			}
			if err := most.sized(int(binary.BigEndian.Uint16(body[3:])), int(binary.BigEndian.Uint16(body[1:]))); err != nil {
				return nil, err
			}
			sizeKnown = true
		}
		if keep {
			out = append(append(out, 0xff, marker), segment...)
		}
		if marker == 0xda { // the dots follow, up to the next marker that is not a part of them
			from := at
			for at < len(in)-1 && (in[at] != 0xff || in[at+1] == 0 || in[at+1] >= 0xd0 && in[at+1] <= 0xd7) {
				at++
			}
			out = append(out, in[from:at]...)
			drawn = true
		}
	}
}

const pngStart = "\x89PNG\r\n\x1a\n"

// What a picture needs. All other chunks can hold a text.
var pngChunks = []string{"IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "cICP", "sBIT", "bKGD", "pHYs"}

func cleanPNG(in []byte, most limits) ([]byte, error) {
	out := append(make([]byte, 0, len(in)), pngStart...)
	first, drawn, turned := true, false, false
	for rest := in[len(pngStart):]; ; {
		if len(rest) < 12 {
			return nil, ErrBroken
		}
		size := int(binary.BigEndian.Uint32(rest))
		if size > len(rest)-12 || binary.BigEndian.Uint32(rest[8+size:]) != crc32.ChecksumIEEE(rest[4:8+size]) {
			return nil, ErrBroken
		}
		whole, kind, body := rest[:12+size], string(rest[4:8]), rest[8:8+size]
		rest = rest[12+size:]
		if first != (kind == "IHDR") {
			return nil, ErrBroken
		}
		switch kind {
		case "IHDR":
			if len(body) != 13 {
				return nil, ErrBroken
			}
			if err := most.sized(int(binary.BigEndian.Uint32(body)), int(binary.BigEndian.Uint32(body[4:]))); err != nil {
				return nil, err
			}
			first = false
		case "acTL":
			return nil, ErrMoving
		case "IDAT":
			drawn = true
		case "eXIf":
			if direction := onlyDirection(body); direction != nil && !turned {
				turned = true
				own := append([]byte(kind), direction...)
				out = append(append(out, 0, 0, 0, directionSize), own...)
				out = binary.BigEndian.AppendUint32(out, crc32.ChecksumIEEE(own))
			}
		}
		if slices.Contains(pngChunks, kind) {
			out = append(out, whole...)
		}
		if kind == "IEND" {
			if !drawn {
				return nil, ErrBroken
			}
			return out, nil
		}
	}
}

const (
	webpExif   = 0x08
	webpXMP    = 0x04
	webpMoving = 0x02
)

func cleanWebP(in []byte, most limits) ([]byte, error) {
	size := int(binary.LittleEndian.Uint32(in[4:]))
	if size > len(in)-8 || size < 4 {
		return nil, ErrBroken
	}
	out := append(make([]byte, 0, len(in)), in[:12]...)
	flags, drawn := 0, false // where the flags are in out
	total := uint32(4)       // the size that the new file says of itself
	chunk := func(header, body []byte) {
		size := binary.LittleEndian.Uint32(header[4:])
		out = append(append(append(out, header...), body...), make([]byte, size%2)...)
		total += 8 + size + size%2
	}
	for rest := in[12 : 8+size]; len(rest) > 0; {
		if len(rest) < 8 {
			return nil, ErrBroken
		}
		kind, size := string(rest[:4]), int(binary.LittleEndian.Uint32(rest[4:]))
		if size > len(rest)-8 {
			return nil, ErrBroken
		}
		header, body := rest[:8], rest[8:8+size]
		rest = rest[min(len(rest), 8+size+size%2):]
		if len(body) < 10 && (kind == "VP8X" || kind == "VP8 " || kind == "VP8L") {
			return nil, ErrBroken
		}
		var width, height int
		switch kind {
		case "VP8X":
			if body[0]&webpMoving != 0 {
				return nil, ErrMoving
			}
			width = 1 + (int(body[4]) | int(body[5])<<8 | int(body[6])<<16)
			height = 1 + (int(body[7]) | int(body[8])<<8 | int(body[9])<<16)
			flags = len(out) + 8
		case "VP8 ":
			if string(body[3:6]) != "\x9d\x01\x2a" {
				return nil, ErrBroken
			}
			width, height = int(binary.LittleEndian.Uint16(body[6:]))&0x3fff, int(binary.LittleEndian.Uint16(body[8:]))&0x3fff
			drawn = true
		case "VP8L":
			if body[0] != 0x2f {
				return nil, ErrBroken
			}
			bits := int(binary.LittleEndian.Uint32(body[1:]))
			width, height = 1+bits&0x3fff, 1+bits>>14&0x3fff
			drawn = true
		case "ALPH", "ICCP":
			chunk(header, body)
			continue
		case "EXIF":
			if direction := onlyDirection(bytes.TrimPrefix(body, []byte("Exif\x00\x00"))); direction != nil && flags > 0 && out[flags]&webpExif == 0 {
				chunk([]byte{'E', 'X', 'I', 'F', directionSize, 0, 0, 0}, direction)
				out[flags] |= webpExif
			}
			continue
		case "ANIM", "ANMF":
			return nil, ErrMoving
		default:
			continue
		}
		if err := most.sized(width, height); err != nil {
			return nil, err
		}
		chunk(header, body)
		if kind == "VP8X" {
			out[flags] &^= webpExif | webpXMP
		}
	}
	if !drawn {
		return nil, ErrBroken
	}
	binary.LittleEndian.PutUint32(out[4:], total)
	return out, nil
}

const directionSize = 26

// onlyDirection makes a new Exif block of directionSize that says nothing but which side of the picture is up, or nil
// when it stands as it is. Without it a photo of a phone would lie on its side.
func onlyDirection(exif []byte) []byte {
	const tag, short = 0x0112, 3
	if len(exif) < 8 {
		return nil
	}
	var order binary.ByteOrder = binary.BigEndian
	if string(exif[:2]) == "II" {
		order = binary.LittleEndian
	}
	at := int(order.Uint32(exif[4:]))
	if at > len(exif)-2 {
		return nil
	}
	entries := exif[at+2:]
	for left := order.Uint16(exif[at:]); left > 0 && len(entries) >= 12; left, entries = left-1, entries[12:] {
		if order.Uint16(entries) != tag || order.Uint16(entries[2:]) != short {
			continue
		}
		direction := order.Uint16(entries[8:])
		if direction < 2 || direction > 8 {
			return nil
		}
		return []byte{'M', 'M', 0, 42, 0, 0, 0, 8, 0, 1, tag >> 8, tag & 0xff, 0, short, 0, 0, 0, 1, 0, byte(direction), 0, 0, 0, 0, 0, 0}
	}
	return nil
}
