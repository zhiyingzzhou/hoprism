package server

import (
	"net/http"
	"sync/atomic"
	"testing"
)

func TestDaeLifecycleUsesNativeActions(t *testing.T) {
	var suspended atomic.Bool
	service := fixtureDae(t, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/api/v1/capabilities":
			send(writer, 200, object{"resources": object{"suspend": object{"available": true}, "resume": object{"available": true}}})
		case "/api/v1/operations/suspend", "/api/v1/operations/resume":
			if request.Method != "POST" {
				t.Error("lifecycle operation must be a native POST")
			}
			suspended.Store(request.URL.Path == "/api/v1/operations/suspend")
			send(writer, 202, object{"operation_id": "transition", "status": "queued"})
		case "/api/v1/operations/transition":
			send(writer, 200, object{"operation_id": "transition", "status": "succeeded"})
		default:
			t.Errorf("wrong lifecycle route %s", request.URL.Path)
			http.NotFound(writer, request)
		}
	})
	for _, command := range []string{"suspend", "resume"} {
		if _, _, err := daeOperation(t.Context(), service, CoreRequest{Op: command}); err != nil {
			t.Fatal(err)
		}
		if suspended.Load() != (command == "suspend") {
			t.Fatal("native lifecycle state did not match the requested action")
		}
	}
}
