// Package jsbox runs untrusted JavaScript inside a bounded, isolated QuickJS WASM sandbox.
package jsbox

import (
	"context"
	"io"
	"sync"
	"sync/atomic"
	"time"

	"github.com/fastschema/qjs"
)

const (
	virtualNoFilesCWD = "/hoprism-sandbox/no-files"
	maxPooledUses     = 32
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

// pooledEntry wraps a reusable QuickJS WASM runtime bound to its own cancellable lifetime.
type pooledEntry struct {
	rt         *qjs.Runtime
	cancelLife context.CancelCauseFunc
	lifeCtx    context.Context
	memLimit   int
	stackLimit int
	uses       int
}

// Pool caches a small number of warm QuickJS WASM runtimes to avoid cold-starting
// wazero on every script invocation. Runtimes that fail, time out, hit memory/stack errors,
// or reach maxPooledUses are closed and discarded immediately.
type Pool struct {
	mu     sync.Mutex
	closed bool
	idle   []*pooledEntry
	max    int
}

// NewPool creates a reusable runtime pool holding at most maxIdle warm runtimes.
func NewPool(maxIdle int) *Pool {
	if maxIdle <= 0 {
		maxIdle = 1
	}
	return &Pool{
		max:  maxIdle,
		idle: make([]*pooledEntry, 0, maxIdle),
	}
}

// Close terminates all idle pooled runtimes.
func (p *Pool) Close() {
	if p == nil {
		return
	}
	p.mu.Lock()
	p.closed = true
	entries := p.idle
	p.idle = nil
	p.mu.Unlock()
	for _, entry := range entries {
		entry.destroy()
	}
}

func (p *Pool) clear() {
	if p == nil {
		return
	}
	p.mu.Lock()
	entries := p.idle
	p.idle = nil
	p.mu.Unlock()
	for _, entry := range entries {
		entry.destroy()
	}
}

func (e *pooledEntry) destroy() {
	if e == nil {
		return
	}
	if e.rt != nil {
		func() {
			defer func() {
				if recover() != nil {
					discardCache.Store(true)
				}
			}()
			e.rt.Close()
		}()
		e.rt = nil
	}
	e.cancelLife(nil)
}

func (p *Pool) take(memLimit, stackLimit int) *pooledEntry {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for i := len(p.idle) - 1; i >= 0; i-- {
		entry := p.idle[i]
		if entry.memLimit == memLimit && entry.stackLimit == stackLimit && entry.lifeCtx.Err() == nil && entry.uses < maxPooledUses {
			last := len(p.idle) - 1
			p.idle[i] = p.idle[last]
			p.idle[last] = nil
			p.idle = p.idle[:last]
			return entry
		}
	}
	return nil
}

func (p *Pool) put(entry *pooledEntry) {
	if p == nil || entry == nil {
		entry.destroy()
		return
	}
	if entry.lifeCtx.Err() != nil || entry.uses >= maxPooledUses {
		entry.destroy()
		return
	}
	p.mu.Lock()
	if p.closed || len(p.idle) >= p.max {
		p.mu.Unlock()
		entry.destroy()
		return
	}
	p.idle = append(p.idle, entry)
	p.mu.Unlock()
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

// Run executes fn inside a fresh sandboxed QuickJS runtime, enforcing slot limits,
// context cancellation, memory/stack caps, virtual empty CWD isolation, and panic recovery.
func Run(ctx context.Context, opts Options, fn func(rt *qjs.Runtime) error) (err error) {
	return RunPooled(ctx, nil, opts, fn)
}

// RunPooled executes fn inside a sandboxed QuickJS runtime, reusing a warm runtime from pool
// when available. If fn returns an error, panics, or times out, the runtime is destroyed rather
// than returned to the pool.
func RunPooled(ctx context.Context, pool *Pool, opts Options, fn func(rt *qjs.Runtime) error) (err error) {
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

	memLimit := opts.MemoryLimit
	if memLimit <= 0 {
		memLimit = 16 << 20
	}
	stackLimit := opts.MaxStackSize
	if stackLimit <= 0 {
		stackLimit = 1 << 20
	}

	var entry *pooledEntry
	if pool != nil {
		if cached := pool.take(memLimit, stackLimit); cached != nil {
			entry = cached
		}
	}

	var callerCause atomic.Pointer[error]
	if entry == nil {
		lifeCtx, cancelLife := context.WithCancelCause(context.Background())
		var startup *time.Timer
		if opts.StartupTimeout > 0 {
			startup = time.AfterFunc(opts.StartupTimeout, func() {
				e := opts.TimeoutError
				callerCause.CompareAndSwap(nil, &e)
				cancelLife(e)
			})
		}
		stopCancel := context.AfterFunc(ctx, func() {
			e := context.Cause(ctx)
			callerCause.CompareAndSwap(nil, &e)
			cancelLife(e)
		})
		rt, initErr := newRuntime(qjs.Option{
			Context:            lifeCtx,
			CWD:                virtualNoFilesCWD,
			CloseOnContextDone: true,
			MemoryLimit:        memLimit,
			MaxStackSize:       stackLimit,
			Stdout:             io.Discard,
			Stderr:             io.Discard,
		})
		stopCancel()
		if startup != nil {
			startup.Stop()
		}
		if initErr != nil {
			cancelLife(nil)
			if p := callerCause.Load(); p != nil && *p != nil {
				return *p
			}
			if cause := context.Cause(ctx); cause != nil {
				return cause
			}
			if opts.InitError != nil {
				return opts.InitError
			}
			return initErr
		}
		entry = &pooledEntry{
			rt:         rt,
			cancelLife: cancelLife,
			lifeCtx:    lifeCtx,
			memLimit:   memLimit,
			stackLimit: stackLimit,
		}
	}

	healthy := false
	defer func() {
		if recover() != nil {
			healthy = false
			if opts.PanicError != nil {
				err = opts.PanicError
			} else {
				err = context.Canceled
			}
		}
		if p := callerCause.Load(); p != nil && *p != nil {
			healthy = false
			err = *p
		}
		if healthy && err == nil && pool != nil {
			entry.uses++
			pool.put(entry)
		} else {
			entry.destroy()
			if discardCache.Load() && pool != nil {
				pool.clear()
			}
		}
	}()

	stopCaller := context.AfterFunc(ctx, func() {
		e := context.Cause(ctx)
		callerCause.CompareAndSwap(nil, &e)
		entry.cancelLife(e)
	})
	defer stopCaller()

	if ctx.Err() != nil {
		return context.Cause(ctx)
	}

	var execTimer *time.Timer
	if opts.ExecutionTimeout > 0 {
		execTimer = time.AfterFunc(opts.ExecutionTimeout, func() {
			e := opts.TimeoutError
			callerCause.CompareAndSwap(nil, &e)
			entry.cancelLife(e)
		})
		defer execTimer.Stop()
	}

	err = fn(entry.rt)
	if err == nil && callerCause.Load() == nil && ctx.Err() == nil && entry.lifeCtx.Err() == nil {
		healthy = true
	}
	return err
}
