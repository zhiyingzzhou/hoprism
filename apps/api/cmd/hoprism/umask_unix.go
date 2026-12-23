//go:build unix

package main

import "syscall"

func restrictProcessUmask() {
	syscall.Umask(0o077)
}
