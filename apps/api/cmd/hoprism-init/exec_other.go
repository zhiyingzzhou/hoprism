//go:build !unix

package main

import (
	"os"
	"os/exec"
)

func execProcess(executable string, argv []string, env []string) error {
	cmd := exec.Command(executable, argv[1:]...)
	cmd.Env = env
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}
