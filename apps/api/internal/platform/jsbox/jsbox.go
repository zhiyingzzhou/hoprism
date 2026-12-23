// Package jsbox runs untrusted JavaScript inside a bounded, isolated QuickJS WASM sandbox.
package jsbox

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/fastschema/qjs"
)

// Options configures resource limits and concurrency gating for a QuickJS evaluation.
type Options struct {
	Slots            chan struct{}
	StartupTimeout   time.Duration
	ExecutionTimeout time.Duration

	MemoryLimit      int
	MaxStackSize     int
	InitError        error
	TimeoutError     error
	SlotTimeoutError error
	PanicError       error
}

// qjs shares a compiled module and its wazero cache across all runtimes. A
// cancelled WASM call can close the module before QJS_Free runs. If teardown
// aborts, discard the cache retaining that runtime's host modules on next use.
var (
	runtimeInitMu sync.Mutex
	discardCache  atomic.Bool
)

func newRuntime(options qjs.Option) (*qjs.Runtime, error) {
	// Cache replacement must exclude other constructors, including the part
	// where qjs instantiates its cached module. Evaluations remain concurrent.
	runtimeInitMu.Lock()
	defer runtimeInitMu.Unlock()
	if err := context.Cause(options.Context); err != nil {
		return nil, err
	}
	options.DisableBuildCache = discardCache.Swap(false)
	rt, err := qjs.New(options)
	if err != nil {
		discardCache.Store(true)
	}
	return rt, err
}

func closeRuntime(rt *qjs.Runtime) {
	defer func() {
		if failure := recover(); failure != nil {
			discardCache.Store(true)
			panic(failure)
		}
	}()
	rt.Close()
}

// Run executes fn inside a fresh sandboxed QuickJS runtime, enforcing slot limits,
// context cancellation, memory/stack caps, empty CWD isolation, and panic recovery.
func Run(ctx context.Context, opts Options, fn func(rt *qjs.Runtime) error) (err error) {
	if opts.Slots != nil {
		select {
		case opts.Slots <- struct{}{}:
			defer func() { <-opts.Slots }()
		case <-ctx.Done():
			if opts.SlotTimeoutError != nil {
				return opts.SlotTimeoutError
			}
			return context.Cause(ctx)
		}
	}

	lifetime, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)

	defer func() {
		if recover() != nil {
			if opts.PanicError != nil {
				err = opts.PanicError
			} else {
				err = context.Canceled
			}
		}
		if cause := context.Cause(lifetime); cause != nil {
			err = cause
		}
	}()

	sandbox, err := os.MkdirTemp("", "hoprism-js-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(sandbox) }()

	var startup *time.Timer
	if opts.StartupTimeout > 0 {
		startup = time.AfterFunc(opts.StartupTimeout, func() {
			cancel(opts.TimeoutError)
		})
		defer startup.Stop()
	}

	memLimit := opts.MemoryLimit
	if memLimit <= 0 {
		memLimit = 16 << 20
	}
	stackLimit := opts.MaxStackSize
	if stackLimit <= 0 {
		stackLimit = 1 << 20
	}

	rt, err := newRuntime(qjs.Option{
		Context:            lifetime,
		CWD:                filepath.Join(sandbox, "no-files"),
		CloseOnContextDone: true,
		MemoryLimit:        memLimit,
		MaxStackSize:       stackLimit,
		Stdout:             io.Discard,
		Stderr:             io.Discard,
	})
	if startup != nil {
		startup.Stop()
	}
	if err != nil {
		if cause := context.Cause(lifetime); cause != nil {
			return cause
		}
		if opts.InitError != nil {
			return opts.InitError
		}
		return err
	}
	defer closeRuntime(rt)

	if lifetime.Err() != nil {
		return context.Cause(lifetime)
	}

	if opts.ExecutionTimeout > 0 {
		execTimer := time.AfterFunc(opts.ExecutionTimeout, func() {
			cancel(opts.TimeoutError)
		})
		defer execTimer.Stop()
	}

	return fn(rt)
}
