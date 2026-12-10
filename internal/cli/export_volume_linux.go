package cli

import "golang.org/x/sys/unix"

// exportVolumeOf reads statfs(2). The vfat and msdos drivers report the
// MSDOS magic for FAT12, FAT16 and FAT32 alike; exFAT, NTFS and ext4 hold
// files far larger than a bundle. Block counts are in fragment-size units.
func exportVolumeOf(directory string) (exportVolume, error) {
	var stat unix.Statfs_t
	if err := unix.Statfs(directory, &stat); err != nil {
		return exportVolume{}, err
	}
	var volume exportVolume
	blockSize := uint64(0)
	if stat.Frsize > 0 {
		blockSize = uint64(stat.Frsize)
	} else if stat.Bsize > 0 {
		blockSize = uint64(stat.Bsize)
	}
	if blockSize > 0 {
		volume.knownSpace = true
		if stat.Bavail > ^uint64(0)/blockSize {
			volume.available = ^uint64(0)
		} else {
			volume.available = stat.Bavail * blockSize
		}
	}
	if int64(stat.Type) == unix.MSDOS_SUPER_MAGIC {
		volume.fileSystem, volume.maxFileBytes = "vfat", fatMaxFileBytes
	}
	return volume, nil
}
