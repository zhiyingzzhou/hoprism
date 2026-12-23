// Package fsutil provides atomic filesystem write helpers.
package fsutil

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
)

// WriteAtomic writes data via a temporary sibling file, fsync, chmod, and atomic rename.
func WriteAtomic(target string, data []byte, dirMode, fileMode os.FileMode) error {
	if err := ReplaceAtomic(target, data, dirMode, fileMode); err != nil {
		return err
	}
	return SyncDir(filepath.Dir(target))
}

// SyncDir persists directory changes on platforms supporting directory fsync.
func SyncDir(dir string) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	directory, err := os.Open(filepath.Clean(dir))
	if err != nil {
		return err
	}
	return errors.Join(directory.Sync(), directory.Close())
}

func ReplaceAtomic(target string, data []byte, dirMode, fileMode os.FileMode) error {
	dir := filepath.Dir(target)
	if err := os.MkdirAll(dir, dirMode); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(target)+".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(fileMode); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, target); err != nil {
		return err
	}
	cleanup = false
	return nil
}
