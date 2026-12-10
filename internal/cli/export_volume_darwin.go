package cli

import "golang.org/x/sys/unix"

// exportVolumeOf reads statfs(2). macOS names FAT12, FAT16 and FAT32 volumes
// "msdos"; exFAT and APFS hold files far larger than a bundle.
func exportVolumeOf(directory string) (exportVolume, error) {
	var stat unix.Statfs_t
	if err := unix.Statfs(directory, &stat); err != nil {
		return exportVolume{}, err
	}
	var volume exportVolume
	if blockSize := uint64(stat.Bsize); blockSize > 0 {
		volume.knownSpace = true
		if stat.Bavail > ^uint64(0)/blockSize {
			volume.available = ^uint64(0)
		} else {
			volume.available = stat.Bavail * blockSize
		}
	}
	if unix.ByteSliceToString(stat.Fstypename[:]) == "msdos" {
		volume.fileSystem, volume.maxFileBytes = "msdos", fatMaxFileBytes
	}
	return volume, nil
}
