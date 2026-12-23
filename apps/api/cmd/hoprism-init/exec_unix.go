//go:build unix

package main

import "golang.org/x/sys/unix"

func execProcess(executable string, argv []string, env []string) error {
	return unix.Exec(executable, argv, env)
}
