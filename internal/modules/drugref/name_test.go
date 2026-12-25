package drugref

import (
	"fmt"
	"io/fs"
	"os"
	"regexp"
	"strings"
	"testing"
	"unicode"
	"unicode/utf8"
)

// Every character there is, one by one.
func TestNameCharacters(t *testing.T) {
	t.Run("OPS-06/S4 only what is on the list", func(t *testing.T) {
		readme, err := fs.ReadFile(os.DirFS("../../../drug-content"), "README.md")
		if err != nil {
			t.Fatal(err)
		}
		_, list, _ := strings.Cut(string(readme), "## อักขระที่ใช้ในชื่อได้")
		list, _, _ = strings.Cut(list, "\n## ")
		told := map[rune]bool{' ': true}
		for _, span := range regexp.MustCompile("`([^`]+)`").FindAllStringSubmatch(list, -1) {
			for _, r := range span[1] {
				told[r] = true
				if unicode.Is(unicode.Latin, r) {
					told[unicode.ToUpper(r)] = true
				}
			}
		}
		for r := rune(0); r <= unicode.MaxRune; r++ {
			if !utf8.ValidRune(r) {
				continue
			}
			err := isWritten("name", string(r))
			// Some of these may not stand alone, but that is another message.
			if allowed := err == nil || !strings.Contains(err.Error(), fmt.Sprintf("(U+%04X)", r)); allowed != told[r] {
				t.Errorf("%q U+%04X: allowed %v, in the README %v", r, r, allowed, told[r])
			}
			if n := len([]rune(canonical(string(r)))); n > 2 {
				t.Errorf("%q becomes %d letters", r, n)
			}
		}
	})
	t.Run("OPS-06/S4 one dash, one space, one quote, and only marks that are Thai", func(t *testing.T) {
		for kind, only := range map[string]struct {
			table *unicode.RangeTable
			may   string
		}{
			"dash":  {unicode.Dash, "-"},
			"space": {unicode.White_Space, " "},
			"quote": {unicode.Quotation_Mark, "'"},
			"mark":  {unicode.M, thaiMarks},
			"digit": {unicode.N, "0123456789"},
		} {
			for r := rune(0); r <= unicode.MaxRune; r++ {
				if unicode.Is(only.table, r) && (compared[r] != "") != strings.ContainsRune(only.may, r) {
					t.Errorf("%s %q U+%04X: allowed %v", kind, r, r, compared[r] != "")
				}
			}
		}
	})
	t.Run("OPS-06/S4 what looks the same counts as one", func(t *testing.T) {
		// Written down without looking at the code, also with characters that are not allowed.
		for _, group := range []string{
			"-‐‑‒–—―−⁃﹘﹣－", "'’‘‚‛′‵´`ʹʼˈ＇", " \u00a0\u2002\u2009\u202f\u3000", "/⁄∕／", ".·•‧∙⋅․", ",‚，", "(（", ")）", "+＋", "%％", "&＆",
			"ขฃ", "คฅ", "าๅ", "aAàÁäåāăǎαΑаА", "bBЬΒ", "cCçćčсС", "eEéèêëēěеЕΕ", "gGğǧ", "hHΗН", "iIíìîïīǐıιΙіІ", "kKκΚкК", "lLłĺ", "mMΜМ", "nNñńňηΝ",
			"oOóòôöőøōǒοοоОσΟ", "pPρрРΡ", "rRř", "sSśšşșѕЅ", "tTťţțτΤтТ", "uUúùûüűūǔμµυ", "vVνѵ", "wWŵωѡ", "xXхХχΧ×", "yYýÿγуУΥ", "zZźžżΖ", "dDďđ", "ÆæӔӕ", "ŒœꟹⱭ"[:4],
			"βß", "δΔ∆",
		} {
			var as string
			for _, r := range group {
				if compared[r] == "" {
					continue
				}
				if form := canonical("x" + string(r) + "x"); as == "" {
					as = form
				} else if form != as {
					t.Errorf("%q in %q compares as %q, others as %q", r, group, form, as)
				}
			}
			if as == "" {
				t.Errorf("nothing in %q is allowed", group)
			}
		}
	})
}

const primeOrAccent = "ถ้าเป็นไพรม์หรืออะพอสทรอฟีให้พิมพ์ ' ถ้าเป็นเครื่องหมายกำกับเสียงให้พิมพ์รวมกับตัวอักษรเป็นตัวเดียว · ให้ดูต้นฉบับ"

func TestNames(t *testing.T) {
	good := build(t, nil, source("1", "", "", ""))
	for _, c := range []struct{ name, text, want string }{
		{"hyphen of a word processor", "Made\u2010up", "U+2010) ในชื่อไม่ได้ · ให้พิมพ์ -"},
		{"hyphen that does not break", "Made\u2011up", "ให้พิมพ์ -"},
		{"dash", "Made\u2013up", "ให้พิมพ์ -"},
		{"minus", "(\u2212)-Made", "ให้พิมพ์ -"},
		{"curved apostrophe", "Maker\u2019s made-up", "ให้พิมพ์ '"},
		{"prime", "Made 2\u2032", "ให้พิมพ์ '"},
		{"double prime", "Made 2\u2033", "ให้พิมพ์ '' ("},
		{"three primes", "Made 2\u2034", "ให้พิมพ์ ''' ("},
		{"double quote", `Made 2"`, "ให้พิมพ์ '' ("},
		{"double quote around a word", `"Made"`, "ถ้าเป็นเครื่องหมายคำพูด"},
		{"curved double quote", "Made 2\u201d", "ให้พิมพ์ '' ("},
		{"double quote of full width", "Made 2\uff02", "ให้พิมพ์ '' ("},
		{"low quote that looks like a comma", "2\u201a3-Made", "ดูต้นฉบับ"},
		{"German letter that looks like beta", "ß-Made", "ให้พิมพ์ β"},
		{"small capital of a form", "\u1d05-Made", "ให้พิมพ์ D ตัวใหญ่"},
		{"other small capital of a form", "\u029f-Made", "ให้พิมพ์ L ตัวใหญ่"},
		{"colon", "Made (1:1)", "ห้ามละหรือแทน"},
		{"colon of full width", "Made (1\uff1a1)", "ห้ามละหรือแทน"},
		{"arrow", "(1\u21924)-Made", "ห้ามละหรือแทน"},
		{"radical or salt", "\u2022Made", "ดูต้นฉบับ"},
		{"Latin letter from the Greek alphabet", "Made \u0391", "ให้พิมพ์อักษรละติน"},
		{"number above the line", "Made 10\u00b3", "ความหมายไม่เปลี่ยน"},
		{"special Latin letter", "Made\u207f", "ดูต้นฉบับ"},
		{"soft hyphen", "Made\u00adup", "ตามต้นฉบับ"},
		{"trade mark", "Made\u2122", "ไม่ต้องใส่"},
		{"(R) that Word changed", "\u00ae-Made", "อาจเป็น (R) หรือ (r) ที่ Word เปลี่ยนให้ ถ้าใช่ให้พิมพ์กลับ ถ้าเป็นเครื่องหมายการค้าจึงไม่ต้องใส่ · ให้ดูต้นฉบับ"},
		{"(C) that Word changed", "\u00a9-Made", "อาจเป็น (C) หรือ (c) ที่ Word เปลี่ยนให้ ถ้าใช่ให้พิมพ์กลับ ถ้าเป็นเครื่องหมายลิขสิทธิ์จึงไม่ต้องใส่ · ให้ดูต้นฉบับ"},
		{"accent or prime", "Made\u00b4", primeOrAccent},
		{"backtick", "Made`", primeOrAccent},
		{"backtick of full width", "Made\uff40", primeOrAccent},
		{"other form of epsilon", "\u03f5-Made", "ให้พิมพ์ \u03b5 (อักษรกรีก)"},
		{"other form of theta", "\u03d1-Made", "ให้พิมพ์ \u03b8 (อักษรกรีก)"},
		{"other form of phi", "\u03d5-Made", "ให้พิมพ์ \u03c6 (อักษรกรีก)"},
		{"other form of beta", "\u03d0-Made", "ให้พิมพ์ \u03b2 (อักษรกรีก)"},
		{"other form of pi", "\u03d6-Made", "ให้พิมพ์ \u03c0 (อักษรกรีก)"},
		{"other form of kappa", "\u03f0-Made", "ให้พิมพ์ \u03ba (อักษรกรีก)"},
		{"sigma at the end of a word", "Made \u03c2", "ให้พิมพ์ \u03c3 (อักษรกรีก)"},
		{"times sign between words", "Made \u00d7 up", "ให้พิมพ์ x ตัวเล็ก เว้นวรรคหน้าและหลัง"},
		{"sign of a millionth", "\u00b5-Made", "ให้พิมพ์ \u03bc (อักษรกรีก)"},
		{"sign of a difference", "\u2206-Made", "ให้พิมพ์ \u0394 (อักษรกรีก)"},
		{"mark on a letter", "Made\u0301", "ถ้าเป็นเครื่องหมายกำกับเสียง ให้พิมพ์ตัวอักษรกับเครื่องหมายเป็นตัวเดียว หรือพิมพ์แค่ตัวอักษร ถ้ามีความหมายอื่น" + seeSource},
		{"letter of another script", "\u0431-Made", "ให้ดูต้นฉบับว่าหมายถึงตัวใด"},

		{"only a dash", "-", "อย่างน้อยหนึ่งตัว"},
		{"only signs", "(.)", "อย่างน้อยหนึ่งตัว"},
		{"space that does not break", "Made\u00a0up", "ช่องว่างธรรมดา"},
		{"times sign", "Made × up", "ให้พิมพ์ x"},
		{"dot in the middle", "Made·up", "ให้พิมพ์ ."},
		{"slash of a fraction", "Made\u2044up", "ให้พิมพ์ /"},
		{"accent apart", "Made\u0301-up", "เป็นตัวเดียว"},
		{"full width", "\uff2dade-up", "ให้พิมพ์ M"},
		{"small digit", "Made₂", "เลขธรรมดา"},
		{"Thai digit", "ตัวยาสมมติ ๒", "ให้พิมพ์ 2"},
		{"Cyrillic", "M\u0430de-up", "U+0430"},
		{"Greek that looks Latin", "Made \u03bd", "สะกดชื่ออักษร"},
		{"letters that became one", "Made ﬁ", "U+FB01"},
		{"a sentence in one letter", "Made \ufdfa", "U+FDFA"},
		{"hidden", "Made\U0001d159up", "U+1D159"},
		{"hidden, of another script", "Made\U00016fe4up", "U+16FE4"},
		{"old kho khuat", "สมมติ\u0E03", "ให้พิมพ์ ข"},
		{"old kho khon", "สมมติ\u0E05", "ให้พิมพ์ ค"},

		{"two sara e", "สมมติ\u0E40\u0E40ก", "สระแอ"},
		{"sara am in two parts", "สมมติก\u0E4D\u0E32", "สระอำ"},
		{"sara am in two parts after a tone", "สมมติก\u0E49\u0E4D\u0E32", "สระ"},
		{"tone inside sara am", "สมมติก\u0E4D\u0E49\u0E32", "สระอำ"},
		{"sara am with the long sign", "สมมติก\u0E4D\u0E45", "สระอำ"},
		{"tone after sara am", "สมมติก\u0E33\u0E49", "ผิดลำดับ"},
		{"tone after sara aa", "สมมติก\u0E32\u0E49", "ผิดลำดับ"},
		{"tone before a vowel above", "สมมติก\u0E48\u0E35", "ผิดลำดับ"},
		{"tone before a vowel below", "สมมติก\u0E48\u0E38", "ผิดลำดับ"},
		{"tone twice", "สมมติก\u0E48\u0E48า", "ผิดลำดับ"},
		{"tone twice after a vowel", "สมมติก\u0E34\u0E48\u0E48", "ผิดลำดับ"},
		{"sara am after thanthakhat", "สมมติก\u0E4C\u0E33", "ผิดลำดับ"},
		{"two vowels above", "สมมติก\u0E34\u0E34", "ผิดลำดับ"},
		{"sara i with a ring", "สมมติก\u0E34\u0E4D", "ผิดลำดับ"},
		{"sara i and sara am", "สมมติก\u0E34\u0E33", "ผิดลำดับ"},
		{"tone before the letter", "สมมติเ\u0E49ก", "ผิดลำดับ"},
		{"tone on a Latin letter", "Made\u0E48", "ผิดลำดับ"},
		{"sara e before sara ae", "สมมติ\u0E40\u0E41ก", "ผิดลำดับ"},
		{"mark after a space", "สมมติ \u0E34ก", "ผิดลำดับ"},
	} {
		t.Run("OPS-06/S4 not written like this: "+c.name, func(t *testing.T) {
			cell := `"` + strings.ReplaceAll(c.text, `"`, `""`) + `"`
			for _, row := range []string{"ING-00004," + cell + ",,,x\n", "ING-00004,," + cell + ",,x\n"} {
				notBuilt(t, nil, source("1", ingredients+row, "", ""), c.want)
				notRead(t, repack(t, good, func(files map[string][]byte) { files["ingredients.csv"] = []byte(ingredients + row) }), c.want)
			}
			notBuilt(t, nil, source("1", "", aliases+"ALI-00003,ING-00001,"+cell+",x\n", ""), c.want)
		})
	}

	for _, pair := range [][2]string{
		{"made-up q", "MADE-UP Q"}, {"Made up q", "Made  up q"}, {"Made-up é", "Made-up E"}, {"Made-up ø", "Made-up o"}, {"Made-up ÿ", "Made-up Ÿ"},
		{"Æmade", "aemade"}, {"œmade", "OEmade"}, {"α-Made", "a-Made"}, {"Δ-Made", "δ-Made"}, {"μ-Made", "u-Made"}, {"สมมติฤๅ", "สมมติฤา"},
	} {
		t.Run("OPS-06/S4 one name: "+pair[0]+" and "+pair[1], func(t *testing.T) {
			notBuilt(t, nil, source("1", ingredients+named(4, pair[0])+named(5, pair[1]), "", ""), "ING-00004")
			for _, name := range pair { // given out the way it was written
				p := read(t, build(t, nil, source("1", ingredients+named(4, name), "", "")))
				if got := p.Ingredients[3].NameEN + p.Ingredients[3].NameTH; got != name {
					t.Errorf("wrote %+q, got %+q", name, got)
				}
			}
		})
	}
	t.Run("OPS-06/S4 advice can be followed", func(t *testing.T) {
		// Whatever is told to be typed as it stands is on the list.
		for r := rune(0); r <= unicode.MaxRune; r++ {
			if compared[r] != "" || !utf8.ValidRune(r) {
				continue
			}
			typed, ok := strings.CutPrefix(instead(r), "ให้พิมพ์ ")
			if !ok {
				continue
			}
			typed, _, _ = strings.Cut(typed, " ")
			for _, c := range typed {
				if compared[c] == "" {
					t.Errorf("%q U+%04X: told to type %q", r, r, typed)
				}
			}
		}
	})
	t.Run("OPS-06/S4 different names", func(t *testing.T) {
		now := ingredients
		for i, name := range []string{
			"(+)-Made", "(-)-Made", "(±)-Made", "+Made", "-Made", "Made", "Made 1", "Made1", "7", "Made l", "Made I", "Made 0", "Made O", "Made 2'", "Made 2", "Made-2", "Made [2]", "Made (2)", "Made 2.5%", "Made 2,5", "Made/2", "Made + 2", "Made & 2", "β-Made", "γ-Made", "λ-Made",
			"กา", "ก่า", "ก้า", "ก๊า", "ก๋า", "กำ", "ก่ำ", "ก้ำ", "เก", "แก", "โก", "ใก", "ไก", "เกา", "แก้", "เก้", "กะ", "กั", "กิ", "กึ", "กี", "กื", "กุ", "กู", "กฺ", "ก็", "กํ", "ก์", "กุ์", "กิ่", "เกี๊ยะ", "ดา", "ตา", "คา", "ฎา", "ฏา", "ซา", "ชา", "ฤทธิ์", "กๆ", "กฯ",
		} {
			now += named(10+i, name)
		}
		if p := read(t, build(t, nil, source("1", now, "", ""))); len(p.Ingredients) != 70 {
			t.Errorf("got %d", len(p.Ingredients))
		}
	})
}

// Unknown is an empty cell. A word for it would become the name of an ingredient for good.
func TestNoName(t *testing.T) {
	good := build(t, nil, source("1", "", "", ""))
	for _, text := range []string{
		"0", "00", "0.0", "(0)", "0 %", "ๆ", "ฯ", "า", "ๅ", "ะ", "ๆ ๆ", "-", "( )",
		"N/A", "n/a", "N / A", "(N/A)", "N.A.", "n.a", "None", "NULL", "unknown", "Not known", "not  available",
		"ไม่ทราบ", "ไม่ ทราบ", "(ไม่ทราบ)", "ไม่ทราบชื่อ", "ไม่รู้", "ไม่รู้ชื่อ", "ไม่มี", "ไม่มีชื่อ", "ไม่มีข้อมูล", "ไม่ระบุ", "ไม่ระบุชื่อ",
	} {
		t.Run("OPS-06/S16 not a name: "+text, func(t *testing.T) {
			for _, row := range []string{"ING-00004," + text + ",,,x\n", "ING-00004,," + text + ",,x\n", "ING-00004,Made-up X," + text + ",,x\n"} {
				notBuilt(t, nil, source("1", ingredients+row, "", ""), "ถ้าไม่ทราบชื่อให้เว้นว่าง")
				notRead(t, repack(t, good, func(files map[string][]byte) { files["ingredients.csv"] = []byte(ingredients + row) }), "ถ้าไม่ทราบชื่อให้เว้นว่าง")
			}
			notBuilt(t, nil, source("1", "", aliases+"ALI-00003,ING-00001,"+text+",x\n", ""), "ไม่ต้องใส่แถวนั้น")
		})
	}
	for _, text := range []string{
		"0", "๐", "００", ".", "?", "- -", "…", "(0)", "ๆ", "N/A", "#N/A", "n.a.", "Ｎ／Ａ", "none", "NULL", "Unknown", "not\u00a0available", "ไม่ทราบ", "(ไม่ทราบ)", "“ไม่ทราบ”", "ไม่ระบุ", "ไม่มีข้อมูล", "ไม่รู้",
	} {
		t.Run("OPS-06/S16 not a source or a reason: "+text, func(t *testing.T) {
			for file, content := range map[string]string{
				"ingredients.csv": ingredients + "ING-00004,Made-up X,,," + text + "\n",
				"aliases.csv":     aliases + "ALI-00003,ING-00001,Made-up X," + text + "\n",
				"changes.csv":     noChanges + "1,ING-00001,urgent," + text + "\n",
			} {
				from := source("1", "", "", "")
				from[file].Data = []byte(content)
				want := "source: ต้องบอกที่มา"
				if file == "changes.csv" {
					want = "reason: ต้องบอกเหตุผล"
				}
				notBuilt(t, nil, from, want)
				notRead(t, repack(t, good, func(files map[string][]byte) { files[file] = []byte(content) }), want)
			}
		})
	}
	t.Run("OPS-06/S16 sources and reasons that only hold such a word", func(t *testing.T) {
		for _, text := range []string{"ไม่ทราบผู้เขียน เอกสารสมมติ", "none 中文", "中文", "x", "7", "ไม่มีในเอกสารสมมติ"} {
			build(t, nil, source("1", ingredients+"ING-00004,Made-up X,,,"+text+"\n", "", noChanges+"1,ING-00001,urgent,"+text+"\n"))
		}
	})
	t.Run("OPS-06/S16 names that only hold such a word", func(t *testing.T) {
		now := ingredients
		for i, name := range []string{"Made-up 0", "0-Made", "10", "Na", "None made-up", "Unknownine made-up", "Made-up n/a", "ไม่ทราบสมมติ", "สมมติไม่มี", "สมมติฯ", "ก"} {
			now += named(10+i, name)
		}
		if p := read(t, build(t, nil, source("1", now, "", ""))); len(p.Ingredients) != 3+11 {
			t.Errorf("got %d", len(p.Ingredients))
		}
	})
}

// What Word took away can be typed back, and is another name than the one without it.
func TestNamesTypedBack(t *testing.T) {
	t.Run("OPS-06/S4 (R) and (C) can be typed back", func(t *testing.T) {
		now := ingredients
		for i, name := range []string{"(R)-Made", "(C)-Made", "Made"} {
			now += fmt.Sprintf("ING-%05d,%s,,,x\n", 10+i, name)
		}
		if p := read(t, build(t, nil, source("1", now, "", ""))); len(p.Ingredients) != 6 {
			t.Errorf("got %d", len(p.Ingredients))
		}
	})
}
