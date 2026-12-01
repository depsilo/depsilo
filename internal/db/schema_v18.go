package db

import (
	"fmt"

	"gorm.io/gorm"
)

// Frozen declaration keeps later serving-view changes out of the v17-to-v18
// upgrade.
type schemaV18DistributionSetFile struct {
	SetID          string `gorm:"primaryKey;size:64;not null"`
	Digest         string `gorm:"primaryKey;size:64;not null"`
	Project        string `gorm:"size:128;not null;index:idx_distribution_set_file_project"`
	Version        string `gorm:"size:128;not null"`
	Filename       string `gorm:"size:255;not null"`
	Size           int64  `gorm:"not null"`
	RequiresPython string `gorm:"size:256;not null;default:''"`
	MetadataDigest string `gorm:"size:64;not null;default:''"`
	MetadataSize   int64  `gorm:"not null;default:0"`
}

func (schemaV18DistributionSetFile) TableName() string { return "distribution_set_files" }

// migrateDistributionServing adds the per-wheel serving view that activation
// derives. No set was served before this version, so the table starts empty
// and is filled when a set is next activated.
func migrateDistributionServing(database *gorm.DB) error {
	if err := database.AutoMigrate(&schemaV18DistributionSetFile{}); err != nil {
		return fmt.Errorf("create distribution serving view: %w", err)
	}
	return nil
}
