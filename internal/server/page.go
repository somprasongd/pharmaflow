package server

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"regexp"
	"strings"
	"sync"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// pageHeaders come with every answer. They tell the browser to load nothing from elsewhere, to show the program in no
// frame, to take every file for what we say it is, and to tell no other site which page was open. The page needs only its
// own files and this server: the build puts no script, style or picture into the page itself (web/src/app/build.test.ts).
// fileAPI has a stricter rule of its own. Not "no-referrer": with it a browser may send "Origin: null" for our own
// requests, and the guard would refuse them. A change here is a new version for the browsers that keep the page (worker).
var pageHeaders = map[string]string{
	fiber.HeaderContentSecurityPolicy: "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	fiber.HeaderXContentTypeOptions:   "nosniff",
	fiber.HeaderReferrerPolicy:        "same-origin",
}

func onlyFromHere(set func(name, value string)) {
	for name, value := range pageHeaders {
		set(name, value)
	}
}

// worker answers /sw.js: what keeps the page in the browser (web/src/sw.ts), after the headers that it has to answer with.
func worker(web fs.FS) fiber.Handler {
	headers, err := json.Marshal(pageHeaders) // sorted, so it changes only with them
	if err != nil {
		panic(err)
	}
	return func(c fiber.Ctx) error {
		code, err := fs.ReadFile(web, "sw.js")
		if err != nil { // not the page: a browser that has a worker keeps it
			return c.SendStatus(http.StatusNotFound)
		}
		return c.Type("js", "utf-8").SendString("const PAGE_HEADERS = " + string(headers) + ";\n" + string(code))
	}
}

// pageVersion is how a page says which one it is, and the server which one it has.
const pageVersion = "X-Page-Version"

var versionInPage = regexp.MustCompile(`<meta name="version" content="([A-Za-z0-9_-]{16})"`)

type webPage struct {
	version func() string // empty when it is not known
	mu      sync.Mutex
	others  map[int64]string // the last version that a device had and the server has not
}

func pageOf(web fs.FS) *webPage {
	return &webPage{others: map[int64]string{}, version: sync.OnceValue(func() string {
		page, _ := fs.ReadFile(web, "index.html")
		if found := versionInPage.FindSubmatch(page); found != nil {
			return string(found[1])
		}
		return ""
	})}
}

func (p *webPage) tell(c fiber.Ctx) error {
	if v := p.version(); v != "" {
		c.Set(pageVersion, v)
	}
	return c.Next()
}

// compare writes down once which device has a page of another version. Nothing is refused for it: bills of an old page
// must always arrive (docs/design/10 section 7).
func (p *webPage) compare(who signIn) signIn {
	return func(c fiber.Ctx) (org.Session, bool, error) {
		at, ok, err := who(c)
		if theirs := c.Get(pageVersion); ok && err == nil && theirs != "" && p.version() != "" && theirs != p.version() && p.isNew(at.Device, theirs) {
			log.Warn(c.Context(), "a device has a page of another version", log.Device(at.Device), log.Page(theirs))
		}
		return at, ok, err
	}
}

func (p *webPage) isNew(device int64, version string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.others[device] == version {
		return false
	}
	p.others[device] = strings.Clone(version) // the library uses its memory again
	return true
}
