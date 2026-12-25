package disk

import "syscall"

func free(folder string) (uint64, error) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(folder, &s); err != nil {
		return 0, err
	}
	block := s.Frsize // what the numbers of blocks count. Bsize can be another size, as with the folders of Docker Desktop
	if block <= 0 {
		block = s.Bsize
	}
	if s.Blocks == 0 || block <= 0 {
		return 0, errNoSize
	}
	return s.Bavail * uint64(block), nil // without what is kept for the administrator
}
