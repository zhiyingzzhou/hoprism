//go:build !unix && !windows

package fsutil

import (
	"io"
	"os"
	"path/filepath"
)

// AcquireProcessLock ensures the lock directory exists on platforms without advisory file locks.
func AcquireProcessLock(path string) (io.Closer, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	return os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600) // #nosec G304 -- caller passes lock file under configured data directory.
}
