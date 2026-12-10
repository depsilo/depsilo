package config

import "fmt"

// ValidateDocument applies the same decoding, normalization, defaults, and
// settings validation used when Depsilo loads a configuration file. configPath
// is where the document is, or is about to be, stored: its relative paths
// resolve against that directory. It does not apply environment overrides or
// mutate process state.
func ValidateDocument(document []byte, configPath string) error {
	if _, err := decodeConfigDocumentAt(document, configPath); err != nil {
		return fmt.Errorf("validate config document: %w", err)
	}
	return nil
}

// decodeConfigDocument decodes a document on its own. Without a location its
// relative paths stay as written.
func decodeConfigDocument(data []byte) (*Config, error) {
	return decodeConfigDocumentAt(data, "")
}
