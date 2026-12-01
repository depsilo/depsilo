package distribution

import (
	"archive/zip"
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"net/mail"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"

	"depsilo/internal/db"
	"go.uber.org/zap"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ErrUnservable means a content-verified set is not a servable Python set: a
// sidecar without its wheel, a wheel filename that disagrees with its declared
// package or version, or a wheel without readable core metadata. Its message
// names the file and contains only validated manifest values.
var ErrUnservable = errors.New("dependency set cannot be served")

// ErrServingConflict means two active sets would serve different bytes under
// one filename. A ServingConflictError names the file.
var ErrServingConflict = errors.New("another active dependency set serves different content under the same filename")

// ServingConflictError names the filename two active sets disagree on.
type ServingConflictError struct {
	Filename string
	SetName  string
}

func (e *ServingConflictError) Error() string {
	return fmt.Sprintf("%s is also served by active set %q with different content", e.Filename, e.SetName)
}

func (e *ServingConflictError) Unwrap() error { return ErrServingConflict }

// metadataReadLimit bounds the core metadata read from a sidecar or a wheel.
// Real METADATA files are kilobytes; long descriptions stay well below this.
const metadataReadLimit = 16 << 20

// ServedObject is one content-addressed object the serving view can open.
type ServedObject struct {
	SHA256 string
	Size   int64
}

// ServedFile is one wheel an active set serves, with the attributes a Python
// simple index advertises for it.
type ServedFile struct {
	ServedObject
	SetID          string
	SetName        string
	SetRevision    string
	Project        string
	Version        string
	Filename       string
	RequiresPython string
	// Metadata is the PEP 658 core-metadata sidecar, when the set has one.
	Metadata *ServedObject
}

// ActiveSet is one selected revision in the serving view.
type ActiveSet struct {
	Name        string
	SetID       string
	Revision    string
	ActivatedAt time.Time
	Projects    []string
	Files       int
}

// ServingView is an immutable snapshot of every active set. A request reads
// one view, so its index and file answers never mix two activation states.
type ServingView struct {
	sets     []ActiveSet
	projects map[string][]ServedFile
	files    map[string]ServedFile
}

var emptyServingView = &ServingView{projects: map[string][]ServedFile{}, files: map[string]ServedFile{}}

// Sets lists the active sets by name.
func (v *ServingView) Sets() []ActiveSet {
	out := make([]ActiveSet, len(v.sets))
	for i, set := range v.sets {
		set.Projects = append([]string(nil), set.Projects...)
		out[i] = set
	}
	return out
}

// Empty reports whether no set is active.
func (v *ServingView) Empty() bool { return len(v.sets) == 0 }

// Project returns the files active sets serve for a project. The name is
// normalized first. A project no active set contains reports false.
func (v *ServingView) Project(name string) ([]ServedFile, bool) {
	files, ok := v.projects[NormalizeProject(name)]
	return append([]ServedFile(nil), files...), ok
}

// Projects lists every normalized project the active sets serve, sorted.
func (v *ServingView) Projects() []string {
	out := make([]string, 0, len(v.projects))
	for project := range v.projects {
		out = append(out, project)
	}
	sort.Strings(out)
	return out
}

// File finds a wheel by the set and digest in its served URL. It reports false
// once that set is no longer active.
func (v *ServingView) File(setID, digest string) (ServedFile, bool) {
	file, ok := v.files[setID+"/"+digest]
	return file, ok
}

var projectSeparators = regexp.MustCompile(`[-_.]+`)

// NormalizeProject applies PEP 503 name normalization.
func NormalizeProject(name string) string {
	return strings.ToLower(projectSeparators.ReplaceAllString(name, "-"))
}

// ServingView returns the current snapshot of active sets. It never blocks
// behind an upload or activation and never returns nil.
func (s *Store) ServingView() *ServingView { return s.serving.Load() }

// ActiveSets lists the active sets of the current serving view.
func (s *Store) ActiveSets() []ActiveSet { return s.ServingView().Sets() }

// Activate selects a set revision for serving after a fresh integrity check.
// It replaces the active revision of the same name; the previous revision is
// kept and can be activated again. Any failure leaves the serving view as it
// was.
func (s *Store) Activate(ctx context.Context, id string) (*Set, error) {
	if err := s.lock(ctx); err != nil {
		return nil, err
	}
	defer s.unlock()
	report, err := s.verify(ctx, id)
	if err != nil {
		return nil, err
	}
	if len(report.Issues) > 0 {
		return nil, ErrIncomplete
	}
	set, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	var rows []db.DistributionSetFile
	if err := s.database.WithContext(ctx).Where("set_id = ?", id).Find(&rows).Error; err != nil {
		return nil, err
	}
	derived := len(rows) == 0
	if derived {
		if rows, err = s.deriveFiles(ctx, set); err != nil {
			return nil, err
		}
	}
	// The conflict check reads before the transaction writes, so a commit by
	// another writer in between fails it with SQLITE_BUSY; rerun it.
	if err := db.RerunOnBusy(ctx, func() error { return s.commitActivation(ctx, set, rows, derived) }); err != nil {
		return nil, err
	}
	// The durable transaction pins a connection until it is released, so the
	// view is reloaded only afterwards.
	if err := s.reloadServing(ctx); err != nil {
		return nil, fmt.Errorf("activated, but the serving view could not be reloaded: %w", err)
	}
	return s.Get(ctx, id)
}

func (s *Store) commitActivation(ctx context.Context, set *Set, rows []db.DistributionSetFile, derived bool) error {
	tx, release, err := db.BeginDurableTransaction(ctx, s.database)
	if err != nil {
		return err
	}
	defer release()
	defer tx.Rollback()
	if err := checkServingConflicts(tx, set.Name, rows); err != nil {
		return err
	}
	if derived {
		if err := tx.CreateInBatches(rows, 100).Error; err != nil {
			return err
		}
	}
	active := db.DistributionActiveSet{Name: set.Name, SetID: set.ID, ActivatedAt: time.Now().UTC()}
	if err := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "name"}}, DoUpdates: clause.AssignmentColumns([]string{"set_id", "activated_at"})}).Create(&active).Error; err != nil {
		return err
	}
	return tx.Commit().Error
}

// Deactivate stops serving the active revision of a set name. The revision
// stays in the catalog and can be activated again.
func (s *Store) Deactivate(ctx context.Context, name string) error {
	if !identifier.MatchString(name) {
		return fmt.Errorf("%w: set name", ErrInvalid)
	}
	if err := s.lock(ctx); err != nil {
		return err
	}
	defer s.unlock()
	result := s.database.WithContext(ctx).Where("name = ?", name).Delete(&db.DistributionActiveSet{})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrNotFound
	}
	return s.reloadServing(ctx)
}

// Open streams a served object from retained storage. The last byte is held
// back until the length and SHA-256 match, so a client never receives corrupt
// bytes as a complete response: the reader fails with ErrIntegrity instead.
func (s *Store) Open(ctx context.Context, object ServedObject) (io.ReadCloser, error) {
	reader, size, err := s.storage.Get(ctx, objectKey(object.SHA256))
	if err != nil {
		// Storage backends word a missing key differently; ask directly.
		if exists, existsErr := s.storage.Exists(ctx, objectKey(object.SHA256)); existsErr == nil && !exists {
			return nil, ErrIncomplete
		}
		return nil, err
	}
	if size != object.Size || object.Size <= 0 {
		_ = reader.Close()
		return nil, ErrIntegrity
	}
	verified := &verifiedReader{ctx: ctx, reader: reader, want: object, hash: sha256.New()}
	return struct {
		io.Reader
		io.Closer
	}{verified, reader}, nil
}

type verifiedReader struct {
	ctx    context.Context
	reader io.Reader
	want   ServedObject
	hash   hash.Hash
	read   int64
	done   bool
}

func (v *verifiedReader) Read(p []byte) (int, error) {
	if v.done {
		return 0, io.EOF
	}
	if err := v.ctx.Err(); err != nil {
		return 0, err
	}
	if len(p) == 0 {
		return 0, nil
	}
	if remaining := v.want.Size - v.read; remaining > 1 {
		if int64(len(p)) > remaining-1 {
			p = p[:remaining-1]
		}
		n, err := v.reader.Read(p)
		v.read += int64(n)
		_, _ = v.hash.Write(p[:n])
		if err == io.EOF {
			if n > 0 {
				return n, nil
			}
			return 0, ErrIntegrity
		}
		return n, err
	}
	var last, extra [1]byte
	if _, err := io.ReadFull(v.reader, last[:]); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return 0, ErrIntegrity
		}
		return 0, err
	}
	_, _ = v.hash.Write(last[:])
	if n, err := io.ReadFull(v.reader, extra[:]); n > 0 {
		return 0, ErrIntegrity
	} else if !errors.Is(err, io.EOF) {
		return 0, err
	}
	if hex.EncodeToString(v.hash.Sum(nil)) != v.want.SHA256 {
		return 0, ErrIntegrity
	}
	v.done = true
	p[0] = last[0]
	return 1, io.EOF
}

func checkServingConflicts(tx *gorm.DB, name string, rows []db.DistributionSetFile) error {
	var others []struct {
		Filename string
		Digest   string
		Name     string
	}
	err := tx.Table("distribution_set_files AS f").
		Select("f.filename, f.digest, a.name").
		Joins("JOIN distribution_active_sets AS a ON a.set_id = f.set_id").
		Where("a.name <> ?", name).
		Find(&others).Error
	if err != nil {
		return err
	}
	served := make(map[string]int, len(others))
	for i, other := range others {
		served[other.Filename] = i
	}
	for _, row := range rows {
		if i, ok := served[row.Filename]; ok && others[i].Digest != row.Digest {
			return &ServingConflictError{Filename: row.Filename, SetName: others[i].Name}
		}
	}
	return nil
}

// deriveFiles builds the serving rows for a verified set: it pairs metadata
// sidecars with their wheels, checks each wheel filename against the declared
// package and version, and reads Requires-Python from the core metadata.
func (s *Store) deriveFiles(ctx context.Context, set *Set) ([]db.DistributionSetFile, error) {
	byName := make(map[string]Object, len(set.Manifest.Objects))
	for _, o := range set.Manifest.Objects {
		byName[o.Filename] = o
	}
	for _, o := range set.Manifest.Objects {
		if o.Kind != "metadata" {
			continue
		}
		wheel, ok := byName[strings.TrimSuffix(o.Filename, ".metadata")]
		if !ok || wheel.Kind != "wheel" {
			return nil, fmt.Errorf("%w: %s has no matching wheel in the set", ErrUnservable, o.Filename)
		}
	}
	rows := make([]db.DistributionSetFile, 0, len(set.Manifest.Objects))
	for _, o := range set.Manifest.Objects {
		if o.Kind != "wheel" {
			continue
		}
		project, version, ok := parseWheelFilename(o.Filename)
		if !ok || project != NormalizeProject(o.Package) || !strings.EqualFold(version, o.Version) {
			return nil, fmt.Errorf("%w: %s does not match its declared package %s %s", ErrUnservable, o.Filename, o.Package, o.Version)
		}
		row := db.DistributionSetFile{SetID: set.ID, Digest: o.SHA256, Project: project, Version: o.Version, Filename: o.Filename, Size: o.Size}
		var err error
		if sidecar, ok := byName[o.Filename+".metadata"]; ok {
			row.MetadataDigest, row.MetadataSize = sidecar.SHA256, sidecar.Size
			row.RequiresPython, err = s.sidecarRequiresPython(ctx, sidecar)
		} else {
			row.RequiresPython, err = s.wheelRequiresPython(ctx, o)
		}
		if err != nil {
			return nil, fmt.Errorf("%s: %w", o.Filename, err)
		}
		rows = append(rows, row)
	}
	if len(rows) == 0 {
		return nil, fmt.Errorf("%w: set declares no wheels", ErrUnservable)
	}
	return rows, nil
}

// parseWheelFilename returns the normalized project and the version of a
// wheel filename: name-version(-build)?-python-abi-platform.whl.
func parseWheelFilename(filename string) (string, string, bool) {
	base, ok := strings.CutSuffix(filename, ".whl")
	if !ok {
		return "", "", false
	}
	parts := strings.Split(base, "-")
	if len(parts) != 5 && len(parts) != 6 {
		return "", "", false
	}
	for _, part := range parts {
		if part == "" {
			return "", "", false
		}
	}
	if len(parts) == 6 && (parts[2][0] < '0' || parts[2][0] > '9') {
		return "", "", false
	}
	return NormalizeProject(parts[0]), parts[1], true
}

func (s *Store) sidecarRequiresPython(ctx context.Context, sidecar Object) (string, error) {
	reader, _, err := s.storage.Get(ctx, objectKey(sidecar.SHA256))
	if err != nil {
		return "", err
	}
	defer reader.Close()
	return readRequiresPython(contextReader{ctx: ctx, reader: reader})
}

// wheelRequiresPython copies the wheel to a private temporary file, because
// zip needs random access and retained storage only streams.
func (s *Store) wheelRequiresPython(ctx context.Context, wheel Object) (string, error) {
	reader, _, err := s.storage.Get(ctx, objectKey(wheel.SHA256))
	if err != nil {
		return "", err
	}
	defer reader.Close()
	tmp, err := os.CreateTemp("", "depsilo-wheel-*")
	if err != nil {
		return "", err
	}
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
	}()
	n, err := io.Copy(tmp, io.LimitReader(contextReader{ctx: ctx, reader: reader}, wheel.Size+1))
	if err != nil {
		return "", err
	}
	if n != wheel.Size {
		return "", ErrIntegrity
	}
	archive, err := zip.NewReader(tmp, wheel.Size)
	if err != nil {
		return "", fmt.Errorf("%w: not a readable wheel archive", ErrUnservable)
	}
	var metadata *zip.File
	for _, entry := range archive.File {
		dir, name, ok := strings.Cut(entry.Name, "/")
		if !ok || name != "METADATA" || !strings.HasSuffix(dir, ".dist-info") {
			continue
		}
		if metadata != nil {
			return "", fmt.Errorf("%w: wheel has more than one .dist-info/METADATA", ErrUnservable)
		}
		metadata = entry
	}
	if metadata == nil {
		return "", fmt.Errorf("%w: wheel has no .dist-info/METADATA", ErrUnservable)
	}
	entry, err := metadata.Open()
	if err != nil {
		return "", fmt.Errorf("%w: wheel METADATA cannot be read", ErrUnservable)
	}
	defer entry.Close()
	return readRequiresPython(contextReader{ctx: ctx, reader: entry})
}

// readRequiresPython reads the Requires-Python header of a core metadata file.
// Absent means any Python version.
func readRequiresPython(r io.Reader) (string, error) {
	message, err := mail.ReadMessage(bufio.NewReader(io.LimitReader(r, metadataReadLimit)))
	if err != nil {
		return "", fmt.Errorf("%w: core metadata headers cannot be parsed", ErrUnservable)
	}
	value := strings.TrimSpace(message.Header.Get("Requires-Python"))
	if len(value) > 256 || strings.IndexFunc(value, func(r rune) bool { return r > unicode.MaxASCII || unicode.IsControl(r) }) >= 0 {
		return "", fmt.Errorf("%w: Requires-Python is too long or not printable ASCII", ErrUnservable)
	}
	return value, nil
}

// reloadServing replaces the serving view with the database's active sets.
// On failure the previous view stays in place.
func (s *Store) reloadServing(ctx context.Context) error {
	view, err := loadServingView(ctx, s.database)
	if err != nil {
		return err
	}
	s.serving.Store(view)
	return nil
}

func loadServingView(ctx context.Context, database *gorm.DB) (*ServingView, error) {
	var active []db.DistributionActiveSet
	if err := database.WithContext(ctx).Order("name").Find(&active).Error; err != nil {
		return nil, err
	}
	if len(active) == 0 {
		return emptyServingView, nil
	}
	ids := make([]string, 0, len(active))
	for _, a := range active {
		ids = append(ids, a.SetID)
	}
	var sets []db.DistributionSet
	if err := database.WithContext(ctx).Select("id", "name", "revision").Where("id IN ?", ids).Find(&sets).Error; err != nil {
		return nil, err
	}
	revisions := make(map[string]db.DistributionSet, len(sets))
	for _, set := range sets {
		revisions[set.ID] = set
	}
	var rows []db.DistributionSetFile
	if err := database.WithContext(ctx).Where("set_id IN ?", ids).Order("project, filename, set_id").Find(&rows).Error; err != nil {
		return nil, err
	}
	bySet := make(map[string][]db.DistributionSetFile, len(active))
	for _, row := range rows {
		bySet[row.SetID] = append(bySet[row.SetID], row)
	}
	view := &ServingView{projects: map[string][]ServedFile{}, files: map[string]ServedFile{}}
	listed := map[string]string{}
	for _, a := range active {
		set, ok := revisions[a.SetID]
		if !ok || set.Name != a.Name {
			zap.L().Warn("distribution: active pointer names a missing or renamed set; not serving it", zap.String("name", a.Name))
			continue
		}
		info := ActiveSet{Name: a.Name, SetID: a.SetID, Revision: set.Revision, ActivatedAt: a.ActivatedAt}
		projects := map[string]bool{}
		for _, row := range bySet[a.SetID] {
			file := ServedFile{
				ServedObject: ServedObject{SHA256: row.Digest, Size: row.Size},
				SetID:        a.SetID, SetName: a.Name, SetRevision: set.Revision,
				Project: row.Project, Version: row.Version, Filename: row.Filename, RequiresPython: row.RequiresPython,
			}
			if row.MetadataDigest != "" {
				file.Metadata = &ServedObject{SHA256: row.MetadataDigest, Size: row.MetadataSize}
			}
			view.files[a.SetID+"/"+row.Digest] = file
			info.Files++
			projects[row.Project] = true
			// Activation refuses different bytes under one filename; the same
			// bytes shared by two sets are listed once.
			if digest, seen := listed[row.Filename]; seen {
				if digest != row.Digest {
					zap.L().Warn("distribution: conflicting active file is not listed", zap.String("filename", row.Filename), zap.String("name", a.Name))
				}
				continue
			}
			listed[row.Filename] = row.Digest
			view.projects[row.Project] = append(view.projects[row.Project], file)
		}
		for project := range projects {
			info.Projects = append(info.Projects, project)
		}
		sort.Strings(info.Projects)
		view.sets = append(view.sets, info)
	}
	for project := range view.projects {
		files := view.projects[project]
		sort.SliceStable(files, func(i, j int) bool { return files[i].Filename < files[j].Filename })
	}
	return view, nil
}
