//go:build !windows

package main

import "context"

func runAsService(func(context.Context, func()) error) bool { return false }
