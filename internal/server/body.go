package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"mime"
	"net/http"
	"slices"
	"strings"

	"github.com/gofiber/fiber/v3"
	"go.yaml.in/yaml/v3"

	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const onlyType = "application/json"

var errNotJSON = problem.New(problem.NotJSON, "not_json", "เซิร์ฟเวอร์รับเฉพาะ application/json")

// onlyJSON refuses every other kind of request before anything looks at it. The generated code would also read a form,
// which another web site can send in the name of the user without the browser asking first.
func onlyJSON(c fiber.Ctx) error {
	if c.Method() == http.MethodGet || c.Method() == http.MethodHead {
		if len(c.Request().Body()) == 0 {
			return c.Next()
		}
	}
	if kind, _, err := mime.ParseMediaType(c.Get(fiber.HeaderContentType)); err != nil || kind != onlyType {
		return errNotJSON
	}
	return c.Next()
}

type mediaType struct {
	Schema *schema `yaml:"schema"`
}

// schema is the part of a JSON schema that says what must be there and of which type. What a value may be is for the
// module.
type schema struct {
	Ref        string             `yaml:"$ref"`
	Type       kinds              `yaml:"type"`
	Required   []string           `yaml:"required"`
	Properties map[string]*schema `yaml:"properties"`
	Items      *schema            `yaml:"items"`

	// Nothing here reads these, so a body with one of them would be let through unread.
	AllOf      yaml.Node `yaml:"allOf"`
	AnyOf      yaml.Node `yaml:"anyOf"`
	OneOf      yaml.Node `yaml:"oneOf"`
	Additional yaml.Node `yaml:"additionalProperties"`

	linked bool
}

// kinds is one type or a list of them.
type kinds []string

func (k *kinds) UnmarshalYAML(n *yaml.Node) error {
	if n.Kind == yaml.ScalarNode {
		*k = kinds{n.Value}
		return nil
	}
	return n.Decode((*[]string)(k))
}

// link puts the named schemas in place of their names, and refuses what complete cannot check.
func (s *schema) link(named map[string]*schema) error {
	if s.linked {
		return nil
	}
	s.linked = true
	if s.Ref != "" {
		name, ok := strings.CutPrefix(s.Ref, "#/components/schemas/")
		if other := named[name]; ok && other != nil {
			if err := other.link(named); err != nil {
				return err
			}
			ref := s.Ref
			if *s = *other; s.Ref != "" {
				return fmt.Errorf("%s: a schema that is only a name for itself", ref)
			}
			return nil
		}
		return fmt.Errorf("%s: there is no such schema", s.Ref)
	}
	if len(s.Type) == 0 || !s.AllOf.IsZero() || !s.AnyOf.IsZero() || !s.OneOf.IsZero() || !s.Additional.IsZero() {
		return errors.New("a request body has a type everywhere, and no allOf, anyOf, oneOf or additionalProperties: internal/server/body.go cannot check them")
	}
	for _, name := range s.Required {
		if s.Properties[name] == nil {
			return fmt.Errorf("%s is required and not described", name)
		}
	}
	for name, p := range s.Properties {
		if err := p.link(named); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	if s.Items != nil {
		return s.Items.link(named)
	}
	return nil
}

// validated is where the generated code looks for a body that was checked (validatedBodyLocalsKey there). It takes the
// names from it exactly. Reading the text again would also take "Changes" for "changes".
const validated = "x-oapi-codegen-validated-body"

var errMalformed = fiber.NewError(http.StatusBadRequest)

// complete refuses a body in which something required is missing, and gives it to the module. Go would read what is
// missing as false, none or unknown, and a module would save that.
func complete(c fiber.Ctx, s *schema) error {
	if s == nil {
		return nil
	}
	read := json.NewDecoder(bytes.NewReader(c.Body()))
	read.UseNumber() // a number of 64 bits stays exact
	var body any
	if read.Decode(&body) != nil {
		return errMalformed
	}
	if _, err := read.Token(); !errors.Is(err, io.EOF) {
		return errMalformed
	}
	missing, ok := s.missing(body, "")
	if !ok {
		return errMalformed
	}
	if len(missing) > 0 {
		return problem.Wrong(missing...)
	}
	c.Locals(validated, body)
	return nil
}

// missing lists every property that must be there and is not, or is null and may not be. It returns false when a value
// has another type than the contract says.
func (s *schema) missing(value any, at string) (all []problem.Field, ok bool) {
	if value == nil {
		if slices.Contains(s.Type, "null") {
			return nil, true
		}
		return []problem.Field{{Name: at, Message: "ช่องนี้ว่างไม่ได้"}}, at != ""
	}
	inside := func(next *schema, value any, name string) {
		found, fits := next.missing(value, strings.TrimPrefix(at+"."+name, "."))
		all, ok = append(all, found...), ok && fits
	}
	switch v := value.(type) {
	case map[string]any:
		ok = slices.Contains(s.Type, "object")
		for _, name := range s.Required {
			if _, there := v[name]; !there {
				all = append(all, problem.Field{Name: strings.TrimPrefix(at+"."+name, "."), Message: "คำขอไม่มีช่องนี้"})
			}
		}
		for _, name := range slices.Sorted(maps.Keys(v)) {
			if next := s.Properties[name]; next != nil {
				inside(next, v[name], name)
			}
		}
	case []any:
		if ok = slices.Contains(s.Type, "array") && s.Items != nil; !ok {
			return nil, false
		}
		for i, one := range v {
			inside(s.Items, one, fmt.Sprint(i))
		}
	case string:
		ok = slices.Contains(s.Type, "string")
	case bool:
		ok = slices.Contains(s.Type, "boolean")
	case json.Number:
		ok = slices.Contains(s.Type, "integer") || slices.Contains(s.Type, "number")
	}
	return all, ok
}
