package db

import (
	"fmt"
	"path/filepath"
	"testing"
)

// The query and the method are the same rule in two languages; a difference
// between them could count an administrator who cannot sign in.
func TestLoginableAdministratorQueryAndMethodAgree(t *testing.T) {
	database, err := Open("sqlite", filepath.Join(t.TempDir(), "administrators.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if sqlDatabase, err := database.DB(); err == nil {
			_ = sqlDatabase.Close()
		}
	})
	if err := database.AutoMigrate(&User{}); err != nil {
		t.Fatal(err)
	}
	for _, role := range []string{"admin", "readonly"} {
		for _, enabled := range []bool{true, false} {
			for _, source := range []string{"local", "", "oidc", "ldap"} {
				for _, hash := range []string{"hash", ""} {
					user := User{Username: fmt.Sprintf("%s-%t-%s-%s", role, enabled, source, hash)}
					if err := database.Create(&user).Error; err != nil {
						t.Fatal(err)
					}
					// A create replaces zero values with the column defaults.
					if err := database.Model(&user).Updates(map[string]any{
						"role": role, "enabled": enabled, "permission_source": source, "password_hash": hash,
					}).Error; err != nil {
						t.Fatal(err)
					}
				}
			}
		}
	}

	var selected []User
	if err := LoginableAdministrators(database).Find(&selected).Error; err != nil {
		t.Fatal(err)
	}
	if len(selected) != 1 || selected[0].Username != "admin-true-local-hash" {
		t.Fatalf("loginable administrators = %+v, want only admin-true-local-hash", selected)
	}
	var users []User
	if err := database.Find(&users).Error; err != nil {
		t.Fatal(err)
	}
	if len(users) != 32 {
		t.Fatalf("users = %d, want 32", len(users))
	}
	for _, user := range users {
		if got, want := user.IsLoginableAdministrator(), user.ID == selected[0].ID; got != want {
			t.Errorf("%s: IsLoginableAdministrator() = %t, the query says %t", user.Username, got, want)
		}
		local := user.PermissionSource == "local" || user.PermissionSource == ""
		if user.IsLocalAccount() != local || user.HasLocalPassword() != (local && user.PasswordHash != "") {
			t.Errorf("%s: IsLocalAccount() = %t, HasLocalPassword() = %t", user.Username, user.IsLocalAccount(), user.HasLocalPassword())
		}
	}
}
