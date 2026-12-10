package cli

import (
	"strings"

	"golang.org/x/sys/windows"
)

// exportVolumeOf asks for the free space and the file system name of the
// volume that holds directory: FAT, FAT16 and FAT32 limit a file below
// 4 GiB; exFAT and NTFS do not.
func exportVolumeOf(directory string) (exportVolume, error) {
	path, err := windows.UTF16PtrFromString(directory)
	if err != nil {
		return exportVolume{}, err
	}
	var available uint64
	if err := windows.GetDiskFreeSpaceEx(path, &available, nil, nil); err != nil {
		return exportVolume{}, err
	}
	volume := exportVolume{available: available, knownSpace: true}
	root := make([]uint16, windows.MAX_LONG_PATH)
	if err := windows.GetVolumePathName(path, &root[0], uint32(len(root))); err != nil {
		return volume, nil
	}
	name := make([]uint16, windows.MAX_PATH+1)
	if err := windows.GetVolumeInformation(&root[0], nil, 0, nil, nil, nil, &name[0], uint32(len(name))); err != nil {
		return volume, nil
	}
	if fileSystem := windows.UTF16ToString(name); strings.HasPrefix(strings.ToUpper(fileSystem), "FAT") {
		volume.fileSystem, volume.maxFileBytes = fileSystem, fatMaxFileBytes
	}
	return volume, nil
}
