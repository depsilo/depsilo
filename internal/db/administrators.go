package db

import "gorm.io/gorm"

// localPermissionSource marks an account whose role and password Depsilo
// owns, rather than an identity provider.
const localPermissionSource = "local"

// LoginableAdministrators selects the accounts that can sign in with a
// password and administer the instance. An instance without one is locked out:
// setup opens again, and changes that would remove the last one are refused.
// IsLoginableAdministrator states the same rule for a loaded account.
func LoginableAdministrators(tx *gorm.DB) *gorm.DB {
	return tx.Model(&User{}).
		Where("role = ? AND enabled = ? AND permission_source = ? AND password_hash <> ''", "admin", true, localPermissionSource)
}

// IsLoginableAdministrator reports whether LoginableAdministrators selects the
// account. Unlike IsLocalAccount it does not accept an empty permission source.
func (u User) IsLoginableAdministrator() bool {
	return u.Role == "admin" && u.Enabled && u.PermissionSource == localPermissionSource && u.PasswordHash != ""
}

// IsLocalAccount reports whether Depsilo, not an identity provider, owns the
// account. An empty permission source counts as local.
func (u User) IsLocalAccount() bool {
	return u.PermissionSource == "" || u.PermissionSource == localPermissionSource
}

// HasLocalPassword reports whether the account can prove a password. It says
// nothing about whether the account is enabled.
func (u User) HasLocalPassword() bool {
	return u.IsLocalAccount() && u.PasswordHash != ""
}
