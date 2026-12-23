//go:build !windows

package helper

import (
	"context"
	"errors"
)

func Run(context.Context, string) error { return errors.New("the print helper runs on Windows only") }
