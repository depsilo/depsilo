package cli

import "fmt"

// fatMaxFileBytes is the largest file FAT12, FAT16 and FAT32 can hold: the
// size field of a directory entry has 32 bits.
const fatMaxFileBytes = 1<<32 - 1

// exportVolume is what the file system that receives a bundle allows. A zero
// value says nothing, and every check passes.
type exportVolume struct {
	// available is the space this user may still write, when knownSpace.
	available  uint64
	knownSpace bool
	// fileSystem names a file system that limits the size of a file, such as
	// "msdos"; maxFileBytes is that limit, or 0 for none known.
	fileSystem   string
	maxFileBytes int64
}

// inspectExportVolume reads the destination's file system; tests replace it
// to stand in for removable media.
var inspectExportVolume = exportVolumeOf

// checkExportDestination refuses, before anything is written, a destination
// that cannot hold a bundle of size bytes: one on a FAT file system, whose
// files end below 4 GiB, and one with less free space than the bundle. Where
// the platform cannot tell, or the size is unknown, the write itself decides.
func checkExportDestination(directory string, size int64) error {
	if size < 0 {
		return nil
	}
	volume, err := inspectExportVolume(directory)
	if err != nil {
		return nil
	}
	if volume.maxFileBytes > 0 && size > volume.maxFileBytes {
		return fmt.Errorf("the bundle is %s, but %s is on a %s (FAT) file system, which cannot hold a file of 4 GiB or more; "+
			"export to a disk formatted as exFAT, NTFS or ext4. Nothing was saved", formatBytes(size), directory, volume.fileSystem)
	}
	if volume.knownSpace && uint64(size) > volume.available {
		return fmt.Errorf("the bundle is %s, but only %s is free at %s; free space there or choose another destination. Nothing was saved",
			formatBytes(size), formatBytes(int64(min(volume.available, 1<<62))), directory)
	}
	return nil
}
