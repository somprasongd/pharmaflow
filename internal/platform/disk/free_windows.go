package disk

import (
	"strings"

	"golang.org/x/sys/windows"
)

func free(folder string) (uint64, error) {
	name, err := windows.UTF16PtrFromString(strings.TrimRight(folder, `\/`) + `\`) // a shared folder needs the last one
	if err != nil {
		return 0, err
	}
	var left, size uint64 // of this account, when it may not use everything
	if err := windows.GetDiskFreeSpaceEx(name, &left, &size, nil); err != nil {
		return 0, err
	}
	if size == 0 {
		return 0, errNoSize
	}
	return left, nil
}
