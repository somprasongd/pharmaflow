package server

import (
	"errors"
	"fmt"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"github.com/gofiber/fiber/v3"
	"go.yaml.in/yaml/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// signIn says who sent a request, in which shop and from which device. It returns false when nobody is signed
// in. What a request says about itself is no proof: no header, setting or parameter names the caller.
type signIn func(fiber.Ctx) (who db.Actor, ok bool, err error)

// nobody is signed in until there is a way to sign in (SYS-03): everything that is not public answers 401.
func nobody(fiber.Ctx) (db.Actor, bool, error) { return db.Actor{}, false, nil }

const public = "public"

// operation is one method and path of openapi.yaml, with the right that it needs and the body that it wants.
type operation struct {
	method, path, permission string
	body                     *schema // nil: none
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
				Permission string `yaml:"x-permission"`
				Body       *struct {
					Required bool                 `yaml:"required"`
					Content  map[string]mediaType `yaml:"content"`
				} `yaml:"requestBody"`
			}
			node := doc.Paths[path][key]
			if err := node.Decode(&o); err != nil {
				return nil, fmt.Errorf("openapi.yaml: %s %s: %w", methods[i], path, err)
			}
			if o.Permission != public && !org.Known(org.Right(o.Permission)) {
				wrong = append(wrong, fmt.Errorf("openapi.yaml: %s %s: x-permission is %q: write public or a right from internal/modules/org/rights.go", methods[i], path, o.Permission))
			}
			var body *schema
			if o.Body != nil {
				body = o.Body.Content[onlyType].Schema
				if len(o.Body.Content) != 1 || body == nil || !o.Body.Required {
					wrong = append(wrong, fmt.Errorf("openapi.yaml: %s %s: a request body is required, and only %s", methods[i], path, onlyType))
				} else if err := body.link(doc.Components.Schemas); err != nil {
					wrong = append(wrong, fmt.Errorf("openapi.yaml: %s %s: %w", methods[i], path, err))
				}
			}
			all = append(all, operation{methods[i], pattern, o.Permission, body})
		}
	}
	return all, errors.Join(wrong...)
}

type checked struct{}

// guard puts the check of every operation before all modules. Fiber matches the address for the check in the
// same way as for the module, so a caller cannot write an address that only one of them knows. Where a fixed path and
// one with a parameter both match, the first one counts, and unlisted sees that the modules have the same order. An
// address under /api that no check covered ends here.
func guard(app *fiber.App, all []operation, who signIn, staff *org.Service) {
	app.Use("/api", onlyJSON)
	for _, o := range all {
		app.Add([]string{o.method}, o.path, func(c fiber.Ctx) error {
			if c.Locals(checked{}) == true {
				return c.Next()
			}
			if o.permission != public {
				if err := allow(c, org.Right(o.permission), who, staff); err != nil {
					return err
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
		if c.Locals(checked{}) != true {
			return errNotFound
		}
		return c.Next()
	})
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

// allow reads who asks and what they may do now, and gives both to the module.
func allow(c fiber.Ctx, needs org.Right, who signIn, staff *org.Service) error {
	actor, ok, err := who(c)
	if err != nil {
		return err
	}
	if !ok {
		return problem.New(problem.SignedOut, "signed_out", "ยังไม่ได้เข้าใช้")
	}
	caller, err := staff.Caller(c.Context(), actor)
	if err != nil {
		return err
	}
	if !caller.May(needs) {
		return org.ErrForbidden
	}
	c.SetContext(org.WithCaller(c.Context(), caller))
	return nil
}
