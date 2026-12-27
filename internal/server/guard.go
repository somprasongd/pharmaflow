package server

import (
	"errors"
	"fmt"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/gofiber/fiber/v3"
	"go.yaml.in/yaml/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// signIn says which device sent a request, in which shop, and who unlocked it. It returns false when the device is not
// signed in. What a request says about itself is no proof: only the cookie counts (org.Service.SignedIn).
type signIn func(fiber.Ctx) (who org.Session, ok bool, err error)

// What an operation can need instead of a right.
const (
	public = "public" // nothing
	device = "device" // a device that is signed in, also when it is locked
	person = "person" // anybody who unlocked the device and works in the shop
)

// operation is one method and path of openapi.yaml, with the right that it needs and the body that it wants.
type operation struct {
	method, path, permission string
	body                     *schema  // of JSON. nil: none
	file                     []string // the types of a file that it takes instead
	tellsRevoked             bool     // a device that was revoked hears so, and not only that it has to sign in
}

var (
	methods  = []string{http.MethodGet, http.MethodPut, http.MethodPost, http.MethodDelete, http.MethodOptions, http.MethodHead, http.MethodPatch, "TRACE", "QUERY"}
	pathPart = regexp.MustCompile(`\{([^}]+)\}`)
	apiPath  = regexp.MustCompile(`^/api(/[a-z0-9-]+|/:[A-Za-z]+)+$`)
)

// operations reads the contract, and refuses one with an operation whose x-permission is missing or unknown.
func operations(spec []byte) ([]operation, error) {
	var doc struct {
		Paths      map[string]map[string]yaml.Node `yaml:"paths"`
		Components struct {
			Schemas map[string]*schema `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(spec, &doc); err != nil {
		return nil, fmt.Errorf("openapi.yaml: %w", err)
	}
	var all []operation
	var wrong []error
	// In this order a fixed part of a path comes before a parameter in its place, because { is after every letter.
	for _, path := range slices.Sorted(maps.Keys(doc.Paths)) {
		pattern := pathPart.ReplaceAllString(path, ":$1")
		if !apiPath.MatchString(pattern) {
			wrong = append(wrong, fmt.Errorf("openapi.yaml: %s: a path starts with /api and has small letters", path))
		}
		for _, key := range slices.Sorted(maps.Keys(doc.Paths[path])) {
			i := slices.IndexFunc(methods, func(m string) bool { return strings.EqualFold(m, key) })
			if i < 0 { // what belongs to every operation of the path, such as parameters
				continue
			}
			var o struct {
				Permission   string `yaml:"x-permission"`
				TellsRevoked bool   `yaml:"x-tells-revoked"`
				Body         *struct {
					Required bool                 `yaml:"required"`
					Content  map[string]mediaType `yaml:"content"`
				} `yaml:"requestBody"`
			}
			node := doc.Paths[path][key]
			if err := node.Decode(&o); err != nil {
				return nil, fmt.Errorf("openapi.yaml: %s %s: %w", methods[i], path, err)
			}
			if !slices.Contains([]string{public, device, person}, o.Permission) && !org.Known(org.Right(o.Permission)) {
				wrong = append(wrong, fmt.Errorf("openapi.yaml: %s %s: x-permission is %q: write public, device, person or a right from internal/modules/org/rights.go", methods[i], path, o.Permission))
			}
			var body *schema
			var file []string
			if o.Body != nil {
				body = o.Body.Content[onlyType].Schema
				if file = filesIn(o.Body.Content); o.Body.Required && file != nil {
					body = nil
				} else if len(o.Body.Content) != 1 || body == nil || !o.Body.Required {
					wrong = append(wrong, fmt.Errorf("openapi.yaml: %s %s: a request body is required, and only %s", methods[i], path, onlyType))
				} else if err := body.link(doc.Components.Schemas); err != nil {
					wrong = append(wrong, fmt.Errorf("openapi.yaml: %s %s: %w", methods[i], path, err))
				}
			}
			all = append(all, operation{methods[i], pattern, o.Permission, body, file, o.TellsRevoked})
		}
	}
	return all, errors.Join(wrong...)
}

// filesIn is the types of a request body when each of them is a file, and nil otherwise.
func filesIn(content map[string]mediaType) []string {
	for kind, m := range content {
		if kind == onlyType || m.Schema == nil || m.Schema.Format != "binary" {
			return nil
		}
	}
	return slices.Sorted(maps.Keys(content))
}

type checked struct{}

// guard puts the check of every operation before all modules. Fiber matches the address for the check in the
// same way as for the module, so a caller cannot write an address that only one of them knows. Where a fixed path and
// one with a parameter both match, the first one counts, and unlisted sees that the modules have the same order. An
// address under /api that no check covered ends here.
func guard(app *fiber.App, all []operation, who signIn, staff *org.Service) {
	app.Use("/api", onlyOurPages)
	for _, o := range all {
		app.Add([]string{o.method}, o.path, func(c fiber.Ctx) error {
			if c.Locals(checked{}) == true {
				return c.Next()
			}
			if o.file == nil {
				if err := onlyJSON(c); err != nil {
					return err
				}
			}
			if o.permission != public {
				if err := allow(c, o, who, staff); err != nil {
					if o.file != nil && errors.Is(err, org.ErrForbidden) { // somebody who unlocked the device
						return refuseFile(c, err)
					}
					return err
				}
			}
			if o.file != nil {
				if err := onlyFile(c, o.file); err != nil {
					return refuseFile(c, err)
				}
			}
			if err := complete(c, o.body); err != nil {
				return err
			}
			c.Locals(checked{}, true)
			return c.Next()
		})
	}
	app.Use("/api", func(c fiber.Ctx) error {
		if c.Locals(checked{}) == true {
			return c.Next()
		}
		if err := onlyJSON(c); err != nil {
			return err
		}
		return errNotFound
	})
}

// refuseFile answers why after the file came in, or sending is over. Only for a device that is signed in, also when it is
// locked: nobody else may keep the server waiting. No operation that takes a file is public.
func refuseFile(c fiber.Ctx, why error) error {
	if err := c.RequestCtx().SetReadDeadline(time.Now().Add(sending)); err != nil {
		return err
	}
	readRest(c)
	return why
}

// unlisted finds what a module serves that is not in the contract, and so has no check of its own: also what it opens
// for every method with Use. It looks at the modules in a server of their own, where nothing else is mixed in. And of
// two paths that match one address, the modules must open the one first that guard checks first.
func unlisted(all []operation, modules []module) error {
	alone := fiber.New()
	for _, m := range modules {
		m.Register(alone)
	}
	at := func(r fiber.Route) int {
		return slices.IndexFunc(all, func(o operation) bool { return o.method == r.Method && o.path == r.Path })
	}
	routes := alone.GetRoutes()
	for i, r := range routes {
		if at(r) < 0 {
			return fmt.Errorf("openapi.yaml: %s %s is not there, and a module serves it", r.Method, r.Path)
		}
		for _, before := range routes[:i] {
			if before.Method == r.Method && at(before) > at(r) && overlap(before.Path, r.Path) {
				return fmt.Errorf("%s %s: a module opens %s before it, and that one matches too", r.Method, r.Path, before.Path)
			}
		}
	}
	return nil
}

// overlap reports whether some address matches both patterns.
func overlap(a, b string) bool {
	x, y := strings.Split(a, "/"), strings.Split(b, "/")
	return slices.EqualFunc(x, y, func(p, q string) bool {
		return p == q || strings.HasPrefix(p, ":") || strings.HasPrefix(q, ":")
	})
}

var errOtherSite = problem.New(problem.Forbidden, "other_site", "คำขอนี้มาจากเว็บอื่น เปิดโปรแกรมจากที่อยู่ของร้านแล้วลองใหม่")

var crossOrigin = http.NewCrossOriginProtection()

// onlyOurPages refuses what a page of another site sends through the browser of a till. The rules are those of Go: the
// browser says where the page came from, and an old one at least its address. A program that is no browser says
// neither, and has no cookie of somebody else.
func onlyOurPages(c fiber.Ctx) error {
	r := http.Request{Method: c.Method(), Host: c.Host(), Header: http.Header{}}
	for _, name := range []string{"Sec-Fetch-Site", "Origin"} {
		r.Header.Set(name, c.Get(name))
	}
	if crossOrigin.Check(&r) != nil {
		return errOtherSite
	}
	return c.Next()
}

// allow reads who asks and what they may do now, and gives both to the module.
func allow(c fiber.Ctx, o operation, who signIn, staff *org.Service) error {
	needs := o.permission
	at, ok, err := who(c)
	if err != nil {
		return err
	}
	if !ok && o.tellsRevoked {
		if err := staff.Revoked(c); err != nil {
			return err
		}
	}
	if !ok {
		return problem.New(problem.SignedOut, "signed_out", "ยังไม่ได้เข้าใช้")
	}
	caller := org.Caller{Session: at}
	if needs != device {
		if at.Staff == 0 {
			return org.ErrLocked
		}
		if caller, err = staff.Caller(c.Context(), at.Actor); err != nil {
			return err
		}
		if needs != person && !caller.May(org.Right(needs)) {
			return org.ErrForbidden
		}
		caller.Session = at
	}
	c.SetContext(org.WithCaller(c.Context(), caller))
	return nil
}
