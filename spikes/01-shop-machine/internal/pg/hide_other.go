//go:build !windows

package pg

import "os/exec"

func hideWindow(*exec.Cmd) {}
