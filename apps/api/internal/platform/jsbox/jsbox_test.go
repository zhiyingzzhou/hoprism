package jsbox

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/fastschema/qjs"
)

func TestTimeoutReleasesSlotAndRetiresInterruptedRuntime(t *testing.T) {
	// The race detector instruments both cold WASM compilations. Only the
	// evaluation itself is subject to the 30 ms budget below.
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	opts := Options{
		Slots:            make(chan struct{}, 1),
		ExecutionTimeout: 30 * time.Millisecond,
		TimeoutError:     errors.New("script timed out"),
	}
	err := Run(ctx, opts, func(rt *qjs.Runtime) error {
		_, err := rt.Eval("timeout.js", qjs.Code("for (;;) {}"))
		return err
	})
	if !errors.Is(err, opts.TimeoutError) {
		t.Fatalf("expected execution timeout, got %v", err)
	}
	if !discardCache.Load() || len(opts.Slots) != 0 {
		t.Fatal("interrupted runtime retained its cache or execution slot")
	}

	opts.ExecutionTimeout = time.Second
	err = Run(ctx, opts, func(rt *qjs.Runtime) error {
		value, err := rt.Eval("next.js", qjs.Code("21 * 2"))
		if err != nil {
			return err
		}
		defer value.Free()
		if value.String() != "42" {
			return errors.New("unexpected result after timeout")
		}
		return nil
	})
	if err != nil || discardCache.Load() {
		t.Fatalf("failed to initialize a clean runtime after timeout: %v", err)
	}
}
