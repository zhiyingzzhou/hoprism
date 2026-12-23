package dae

import (
	"maps"
	"os"
	"slices"
	"testing"

	"go.yaml.in/yaml/v3"

	"hoprism/internal/coreclient"
)

// Both controller families share the CoreRequest entry point, including some operation names.
func TestCoreOperationContract(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/api-contract/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Components struct {
			Schemas map[string]struct {
				Properties map[string]struct{ Enum []string }
			}
		}
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatal(err)
	}
	declared := spec.Components.Schemas["CoreRequest"].Properties["op"].Enum
	registered := slices.AppendSeq(slices.Collect(maps.Keys(routes)), maps.Keys(coreclient.Commands))
	// Server-side synthetic operations handled directly in internal/server/controller.go.
	registered = append(registered, "closeBatch", "rulesSummary")
	slices.Sort(registered)
	slices.Sort(declared)
	registered = slices.Compact(registered)
	if !slices.Equal(declared, registered) {
		t.Fatalf("CoreRequest operations differ from controller routes\ndeclared: %v\nregistered: %v", declared, registered)
	}
}
