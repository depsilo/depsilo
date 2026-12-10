package cache

import (
	"time"
)

const (
	// revalidateParentsTTL bounds how long a purge asks cascade parents to
	// revalidate the keys it removed.
	revalidateParentsTTL = 24 * time.Hour
	// revalidateParentsLimit bounds the marks kept in memory.
	revalidateParentsLimit = 10000
)

// MarkRevalidateParents asks the cascade parent of each key to revalidate its
// own copy the next time this node fills the key, for a day: a package purge
// removes the local copy, and without the mark a parent would answer the
// refill with the very bytes that were purged. The marks live in memory only;
// after a restart an operator purges again.
func (m *Manager) MarkRevalidateParents(keys []string) {
	if len(keys) == 0 {
		return
	}
	m.revalidateMu.Lock()
	defer m.revalidateMu.Unlock()
	now := time.Now()
	for key, expires := range m.revalidateParents {
		if !now.Before(expires) {
			delete(m.revalidateParents, key)
		}
	}
	for _, key := range keys {
		if _, marked := m.revalidateParents[key]; !marked && len(m.revalidateParents) >= revalidateParentsLimit {
			break
		}
		m.revalidateParents[key] = now.Add(revalidateParentsTTL)
	}
}

// revalidateParentsFor reports whether a fill of key must ask its cascade
// parent to revalidate.
func (m *Manager) revalidateParentsFor(key string) bool {
	m.revalidateMu.Lock()
	defer m.revalidateMu.Unlock()
	expires, marked := m.revalidateParents[key]
	if marked && !time.Now().Before(expires) {
		delete(m.revalidateParents, key)
		return false
	}
	return marked
}

// clearRevalidateParents drops the mark once a fill has committed fresh bytes.
func (m *Manager) clearRevalidateParents(key string) {
	m.revalidateMu.Lock()
	defer m.revalidateMu.Unlock()
	delete(m.revalidateParents, key)
}
