package server

import (
	"fmt"

	"gorm.io/gorm"

	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/distribution"
)

// openPackageStorage opens the object storage of the package cache.
func openPackageStorage(cfg config.StorageConfig) (cache.Storage, error) {
	switch cfg.Type {
	case "local":
		storage, err := cache.NewLocalStorage(cfg.Path)
		if err != nil {
			return nil, fmt.Errorf("init local storage: %w", err)
		}
		return storage, nil
	case "s3":
		storage, err := cache.NewS3Storage(cfg.Endpoint, cfg.Bucket, cfg.Region, cfg.AccessKey, cfg.SecretKey)
		if err != nil {
			return nil, fmt.Errorf("init s3 storage: %w", err)
		}
		return storage, nil
	default:
		return nil, fmt.Errorf("unsupported storage type: %s", cfg.Type)
	}
}

// openDistributionStore opens the retained dependency drafts, or returns nil
// when distribution is disabled. They own independent storage and accounting
// and never enter cache.Manager or ordinary expiry/LRU cleanup.
func openDistributionStore(database *gorm.DB, cfg *config.Config) (*distribution.Store, error) {
	if !cfg.Distribution.Enabled {
		return nil, nil
	}
	retained, err := distribution.NewStorage(cfg.Distribution, cfg.Storage, cfg.CompileCache.Storage)
	if err != nil {
		return nil, fmt.Errorf("initialize distribution storage: %w", err)
	}
	store, err := distribution.NewStore(database, retained, distribution.Limits{
		MaxObjectBytes: cfg.Distribution.MaxObjectBytes, MaxStorageBytes: cfg.Distribution.MaxSizeBytes,
	})
	if err != nil {
		return nil, fmt.Errorf("initialize distribution catalog: %w", err)
	}
	// Transfer trust is explicit configuration. Fail startup on a malformed
	// key rather than serving with a smaller trusted set than declared.
	var keys distribution.TransferKeys
	if keys.Trusted, err = distribution.ParseTrustedKeys(cfg.Distribution.TrustedTransferKeys); err != nil {
		return nil, err
	}
	if cfg.Distribution.TransferSigningKeyFile != "" {
		if keys.Signer, err = distribution.LoadSigningKey(cfg.Distribution.TransferSigningKeyFile); err != nil {
			return nil, fmt.Errorf("distribution.transfer_signing_key_file: %w", err)
		}
	}
	store.ConfigureTransfer(keys)
	return store, nil
}
