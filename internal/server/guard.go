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

// operation is one method and path of openapi.yaml, with the right that it needs.
type operation struct{ method, path, permission string }

var (
	methods  = []string{http.MethodGet, http.MethodPut, http.MethodPost, http.MethodDelete, http.MethodOptions, http.MethodHead, http.MethodPatch, "TRACE", "QUERY"}
	pathPart = regexp.MustCompile(`\{([^}]+)\}`)
	apiPath  = regexp.MustCompile(`^/api(/[a-z0-9-]+|/:[A-Za-z]+)+$`)
)

// operations reads the contract, and refuses one with an operation whose x-permission is missing or unknown.
func operations(spec []byte) ([]operation, error) {
	var doc struct {
		Paths map[string]map[string]yaml.Node `yaml:"paths"`
	}
	if err := yaml.Unmarshal(spec, &doc); err != nil {
		return nil, fmt.Errorf("openapi.yaml: %w", err)
	}
	var all []operation
	var wrong []error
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
			}
			node := doc.Paths[path][key]
			if err := node.Decode(&o); err != nil {
				return nil, fmt.Errorf("openapi.yaml: %s %s: %w", methods[i], path, err)
			}
			if o.Permission != public && !org.Known(org.Right(o.Permission)) {
				wrong = append(wrong, fmt.Errorf("openapi.yaml: %s %s: x-permission is %q: write public or a right from internal/modules/org/rights.go", methods[i], path, o.Permission))
			}
			all = append(all, operation{methods[i], pattern, o.Permission})
		}
	}
	return all, errors.Join(wrong...)
}

type checked struct{}

// guard puts the check of every operation before all modules. Fiber matches the address for the check in the
// same way as for the module, so a caller cannot write an address that only one of them knows. An address
// under /api that no check covered ends here.
func guard(app *fiber.App, all []operation, who signIn, staff *org.Service) {
	for _, o := range all {
		app.Add([]string{o.method}, o.path, func(c fiber.Ctx) error {
			if o.permission != public {
				if err := allow(c, org.Right(o.permission), who, staff); err != nil {
					return err
				}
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

// unlisted finds what a module serves that is not in the contract, and so has no check of its own.
func unlisted(app *fiber.App, all []operation) error {
	for _, r := range app.GetRoutes(true) {
		if !slices.ContainsFunc(all, func(o operation) bool { return o.method == r.Method && o.path == r.Path }) {
			return fmt.Errorf("openapi.yaml: %s %s is not there, and a module serves it", r.Method, r.Path)
		}
	}
	return nil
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
		return problem.New(problem.Forbidden, "forbidden", "คุณไม่มีสิทธิ์ทำรายการนี้ ให้เจ้าของร้านเปิดสิทธิ์หรือทำให้")
	}
	c.SetContext(org.WithCaller(c.Context(), caller))
	return nil
}
