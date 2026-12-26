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
	"strconv"
	"strings"

	"github.com/gofiber/fiber/v3"
	"go.yaml.in/yaml/v3"

	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const onlyType = "application/json"

var (
	errNotJSON = problem.New(problem.NotJSON, "not_json", "เซิร์ฟเวอร์รับเฉพาะ application/json")
	errNoFile  = problem.New(problem.NotJSON, "not_this_type", "ส่งไฟล์ชนิดนี้ที่นี่ไม่ได้")
)

// onlyJSON refuses every other kind of request before anything looks at it. The generated code would also read a form,
// which another web site can send in the name of the user without the browser asking first. It reads what is JSON whole.
func onlyJSON(c fiber.Ctx) error {
	if err := whole(c); err != nil {
		return err
	}
	if c.Method() == http.MethodGet || c.Method() == http.MethodHead {
		if len(c.Request().Body()) == 0 {
			return nil
		}
	}
	if kind, _, err := mime.ParseMediaType(c.Get(fiber.HeaderContentType)); err != nil || kind != onlyType {
		return errNotJSON
	}
	return nil
}

// onlyFile is for an operation that takes a file, and comes after the right was asked for: until then the file stays on
// the line, so nobody else can fill the memory with one. The browser asks before another web site sends these types.
// What the file really is, its content says.
func onlyFile(c fiber.Ctx, types []string) error {
	if kind, _, err := mime.ParseMediaType(c.Get(fiber.HeaderContentType)); err != nil || !slices.Contains(types, kind) {
		return errNoFile
	}
	return nil
}

// whole puts the body of a request into memory, no more than mostBytes. With StreamRequestBody the library does not, and
// its own Request().Body() would read one without an end.
func whole(c fiber.Ctx) error {
	from := c.Request().BodyStream()
	if from == nil {
		return nil
	}
	if c.Request().Header.ContentLength() > mostBytes { // not one byte more is read
		return fiber.ErrRequestEntityTooLarge
	}
	body, err := io.ReadAll(io.LimitReader(from, mostBytes+1))
	if err != nil {
		return errMalformed
	}
	if len(body) > mostBytes {
		return fiber.ErrRequestEntityTooLarge
	}
	c.Request().SetBodyRaw(body)
	return nil
}

type mediaType struct {
	Schema *schema `yaml:"schema"`
}

// schema is the part of a JSON schema that says what must be there and of which type. What a value may be is for the
// module.
type schema struct {
	Ref        string             `yaml:"$ref"`
	Type       kinds              `yaml:"type"`
	Format     string             `yaml:"format"`
	Required   []string           `yaml:"required"`
	Properties map[string]*schema `yaml:"properties"`
	Items      *schema            `yaml:"items"`
	MaxItems   int                `yaml:"maxItems"`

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
	if slices.Contains(s.Type, "array") {
		if s.Items == nil || s.MaxItems < 1 {
			return errors.New("an array in a request body has items and maxItems: a module goes through all of them")
		}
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
	var missing []problem.Field
	if !s.missing(body, "", &missing) {
		return errMalformed
	}
	if len(missing) > 0 {
		return problem.Wrong(missing...)
	}
	c.Locals(validated, body)
	return nil
}

// deepest is how many levels of a request are read: a schema that holds itself has no end, and each name of a field
// holds all levels above it.
const deepest = 20

// missing adds every property that must be there and is not, is null and may not be, or has too many items. It returns
// false when a value has another type than the contract says. It stops when there is more than one answer names.
func (s *schema) missing(value any, at string, all *[]problem.Field) bool {
	if len(*all) > problem.MostFields {
		return true
	}
	if strings.Count(at, ".") >= deepest {
		return false
	}
	add := func(name, message string) { *all = append(*all, problem.Field{Name: name, Message: message}) }
	below := func(name string) string { return strings.TrimPrefix(at+"."+name, ".") }
	switch v := value.(type) {
	case nil:
		if slices.Contains(s.Type, "null") {
			return true
		}
		add(at, "ช่องนี้ว่างไม่ได้")
		return at != ""
	case map[string]any:
		for _, name := range s.Required {
			if _, there := v[name]; !there {
				add(below(name), "คำขอไม่มีช่องนี้")
			}
		}
		for _, name := range slices.Sorted(maps.Keys(s.Properties)) {
			if one, there := v[name]; there && !s.Properties[name].missing(one, below(name), all) {
				return false
			}
		}
		return slices.Contains(s.Type, "object")
	case []any:
		if !slices.Contains(s.Type, "array") {
			return false
		}
		if len(v) > s.MaxItems {
			add(at, fmt.Sprintf("ส่งได้ไม่เกิน %d รายการ", s.MaxItems))
			return true
		}
		for i, one := range v {
			if !s.Items.missing(one, below(strconv.Itoa(i)), all) {
				return false
			}
		}
		return true
	case string:
		return slices.Contains(s.Type, "string")
	case bool:
		return slices.Contains(s.Type, "boolean")
	default: // json.Number
		return slices.Contains(s.Type, "integer") || slices.Contains(s.Type, "number")
	}
}
