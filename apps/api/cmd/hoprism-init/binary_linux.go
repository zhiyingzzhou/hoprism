package main

import (
	"errors"
	"io"
	"os"
	"strconv"

	"golang.org/x/sys/unix"
)

func descriptorPath(binary *os.File) string { return "/proc/self/fd/" + strconv.Itoa(int(binary.Fd())) }

func openRegular(root *os.Root, name string) (*os.File, error) {
	dir, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer func() { _ = dir.Close() }()
	fd, err := unix.Openat(int(dir.Fd()), name, unix.O_NOFOLLOW|unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(fd), name)
	if info, err := file.Stat(); err != nil || !info.Mode().IsRegular() {
		_ = file.Close()
		return nil, errors.New("invalid update file")
	}
	return file, nil
}

// Hash and exec the same sealed copy. Replacing a path or writing the original
// inode after validation cannot change the executable handed to the kernel.
func openRuntimeBinary(root *os.Root, name string) (*os.File, error) {
	source, err := openRegular(root, name)
	if err != nil {
		return nil, err
	}
	defer func() { _ = source.Close() }()
	info, err := source.Stat()
	const limit = 128 << 20
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 || info.Size() > limit {
		return nil, errors.New("invalid staged executable")
	}
	mem, err := unix.MemfdCreate("hoprism", unix.MFD_ALLOW_SEALING|unix.MFD_CLOEXEC)
	if err != nil {
		return nil, err
	}
	sealed := os.NewFile(uintptr(mem), "hoprism")
	if _, err = io.CopyN(sealed, source, info.Size()); err == nil {
		_, err = unix.FcntlInt(sealed.Fd(), unix.F_ADD_SEALS, unix.F_SEAL_WRITE|unix.F_SEAL_GROW|unix.F_SEAL_SHRINK|unix.F_SEAL_SEAL)
	}
	if err == nil {
		_, err = sealed.Seek(0, io.SeekStart)
	}
	if err != nil {
		_ = sealed.Close()
		return nil, err
	}
	return sealed, nil
}
