package server

import (
	"encoding/json"
	"io/fs"
	"net/http"

	"github.com/gofiber/fiber/v3"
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
