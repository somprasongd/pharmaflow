package disk

import "syscall"

func free(folder string) (uint64, error) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(folder, &s); err != nil {
		return 0, err
	}
	if s.Blocks == 0 || s.Bsize == 0 {
		return 0, errNoSize
	}
	return s.Bavail * uint64(s.Bsize), nil // without what is kept for the administrator
}
