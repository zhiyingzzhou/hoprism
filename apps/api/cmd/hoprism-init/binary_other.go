//go:build !linux

package main

import (
	"errors"
	"os"
	"strconv"
)

func descriptorPath(binary *os.File) string { return "/dev/fd/" + strconv.Itoa(int(binary.Fd())) }
func openRegular(root *os.Root, name string) (*os.File, error) {
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("invalid staged executable")
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	if opened, err := f.Stat(); err != nil || !os.SameFile(info, opened) {
		_ = f.Close()
		return nil, errors.New("staged executable changed")
	}
	return f, nil
}

func openRuntimeBinary(root *os.Root, name string) (*os.File, error) {
	file, err := openRegular(root, name)
	if err != nil {
		return nil, err
	}
	if info, err := file.Stat(); err != nil || info.Mode().Perm()&0111 == 0 || info.Size() > 128<<20 {
		_ = file.Close()
		return nil, errors.New("invalid staged executable")
	}
	return file, nil
}
