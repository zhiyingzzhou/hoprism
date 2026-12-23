package problem

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestWrappedWriteConflict(t *testing.T) {
	for _, cause := range []error{ErrSourceChanged, NewLocalizedError("GENERATION_CHANGED", "", "更新", "changed"), NewLocalizedError("PROFILE_CONFLICT", "", "冲突", "conflict")} {
		for _, status := range []int{500, 422} {
			req := httptest.NewRequest(http.MethodPost, "/", nil)
			err := fmt.Errorf("commit: %w", cause)
			for _, write := range []func(http.ResponseWriter, *http.Request, int, error){WriteErr, func(w http.ResponseWriter, r *http.Request, status int, err error) {
				WriteError(w, r, status, "failed", err)
			}} {
				rec := httptest.NewRecorder()
				write(rec, req, status, err)
				if rec.Code != http.StatusConflict {
					t.Fatalf("%v returned %d", cause, rec.Code)
				}
			}
		}
	}
}
