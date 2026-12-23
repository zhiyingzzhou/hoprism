package server

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestConcurrentPreferencesDoNotClobberOtherKeys(test *testing.T) {
	dashboard := isolatedApp(test, "http://127.0.0.1:1")
	router := dashboard.routes()
	write := func(method, payload string) int {
		request := newPanelRequest(method, "http://localhost/api/settings", strings.NewReader(payload))
		result := httptest.NewRecorder()
		router.ServeHTTP(result, request)
		return result.Code
	}
	if write("PUT", `{"theme":"dark","homeCards":{"ip":false},"tileOrder":["MEMORY"]}`) != 204 {
		test.Fatal("setup")
	}
	var completed sync.WaitGroup
	for index := range 16 {
		completed.Add(1)
		go func() {
			defer completed.Done()
			if write("PATCH", fmt.Sprintf(`{"homeCards":{"card%d":true}}`, index)) != 204 {
				test.Error("merge failed")
			}
		}()
	}
	completed.Wait()
	if write("PATCH", `{"homeCards":{"card3":null},"tileOrder":["UPLOAD"]}`) != 204 {
		test.Fatal("delete/replace")
	}
	var settings struct {
		Theme     string
		HomeCards map[string]bool
		TileOrder []string
	}
	rawPrefs, _ := json.Marshal(readUserPreferences(test, dashboard, testAdminID))
	if err := json.Unmarshal(rawPrefs, &settings); err != nil {
		test.Fatal(err)
	}
	if settings.Theme != "dark" || len(settings.HomeCards) != 16 || settings.HomeCards["ip"] || len(settings.TileOrder) != 1 || settings.TileOrder[0] != "UPLOAD" {
		test.Fatal(settings)
	}
	if _, exists := settings.HomeCards["card3"]; exists {
		test.Fatal("null must remove nested keys")
	}
	blob := strings.Repeat("x", 40000)
	first, _ := json.Marshal(map[string]string{"first": blob})
	second, _ := json.Marshal(map[string]string{"second": blob})
	if write("PATCH", string(first)) != 204 || write("PATCH", string(second)) != 400 || write("PATCH", `null`) != 400 {
		test.Fatal("document bounds")
	}
	after := readUserPreferences(test, dashboard, testAdminID)
	if after["first"] != blob || after["second"] != nil {
		test.Fatal("partial or lost write")
	}
}
