package db

import (
	"fmt"

	"gorm.io/gorm"
)

// migrateRetireEntitlement drops the tables of the retired paid edition
// (ADR-0010): the stored license key and the trial record created in v1, and
// the transfer-bundle export ledger created in v16. Without it every database,
// including a new one, would keep tables that no model describes.
func migrateRetireEntitlement(database *gorm.DB) error {
	for _, table := range []string{"license_storages", "trial_records", "distribution_exports"} {
		if err := database.Migrator().DropTable(table); err != nil {
			return fmt.Errorf("drop %s: %w", table, err)
		}
	}
	return nil
}
