//go:build !linux && !darwin && !windows

package cli

// exportVolumeOf knows nothing about the file systems of other platforms; the
// write of the bundle itself then decides.
func exportVolumeOf(string) (exportVolume, error) {
	return exportVolume{}, nil
}
