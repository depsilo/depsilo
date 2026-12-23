package api

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// ginHWithoutEnvelope lists the bodies that are neither typed nor the error
// envelope, as "<file> <keys>".
var ginHWithoutEnvelope = map[string]string{
	"admin/projects.go sbom":   "wraps an SBOM document that is already encoded, whose format is a published standard",
	"admin/quarantine.go code": "answers an unknown approval without a message",
}

// TestGinHBodiesAreErrorEnvelopes keeps gin.H for the {code, message} error
// envelope that docs/compatibility.md promises. Every other response body is a
// type in internal/api/contract, which the browser's types are generated from.
func TestGinHBodiesAreErrorEnvelopes(t *testing.T) {
	exceptions := make(map[string]bool)
	fset := token.NewFileSet()
	for _, root := range []string{".", "../middleware"} {
		err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
			if err != nil {
				return err
			}
			ast.Inspect(file, func(node ast.Node) bool {
				literal, ok := node.(*ast.CompositeLit)
				if !ok || !isGinH(literal.Type) {
					return true
				}
				keys := literalKeys(literal)
				if !slices.Contains(keys, "code") || !slices.Contains(keys, "message") {
					name := filepath.ToSlash(path) + " " + strings.Join(keys, ",")
					if _, listed := ginHWithoutEnvelope[name]; listed {
						exceptions[name] = true
					} else {
						t.Errorf("%s: gin.H with keys %v is not a {code, message} error; return a type from internal/api/contract",
							fset.Position(literal.Pos()), keys)
					}
				}
				// A map nested in an error body is part of that body.
				return false
			})
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	for name := range ginHWithoutEnvelope {
		if !exceptions[name] {
			t.Errorf("ginHWithoutEnvelope lists %q, which no longer exists", name)
		}
	}
}

func isGinH(expression ast.Expr) bool {
	selector, ok := expression.(*ast.SelectorExpr)
	if !ok || selector.Sel.Name != "H" {
		return false
	}
	receiver, ok := selector.X.(*ast.Ident)
	return ok && receiver.Name == "gin"
}

func literalKeys(literal *ast.CompositeLit) []string {
	var keys []string
	for _, element := range literal.Elts {
		if pair, ok := element.(*ast.KeyValueExpr); ok {
			if key, ok := pair.Key.(*ast.BasicLit); ok {
				keys = append(keys, strings.Trim(key.Value, "\"`"))
			}
		}
	}
	return keys
}
