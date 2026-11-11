package store

import (
	"context"
	"errors"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	ErrFolderInput     = errors.New("目录路径或名称无效")
	ErrFolderProtected = errors.New("系统目录和默认成片目录不能改名、移动或删除")
	ErrFolderExists    = errors.New("目标目录已有同名文件夹")
	ErrFolderNotEmpty  = errors.New("只能删除空文件夹，请先移出或删除其中内容")
)

func validateFolderName(name string) error {
	if name == "" || strings.TrimSpace(name) != name || name == "." || name == ".." || utf8.RuneCountInString(name) > 64 || strings.ContainsAny(name, "/\\") {
		return ErrFolderInput
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return ErrFolderInput
		}
	}
	return nil
}

func validateFolderPath(path []string) error {
	if len(path) == 0 || len(path) > 12 {
		return ErrFolderInput
	}
	for _, name := range path {
		if err := validateFolderName(name); err != nil {
			return err
		}
	}
	return nil
}

func folderChildren(folders map[string]FsFolder, path []string) (map[string]FsFolder, error) {
	children := folders
	for _, name := range path {
		folder, ok := children[name]
		if !ok {
			return nil, ErrNotFound
		}
		if folder.Folders == nil {
			folder.Folders = map[string]FsFolder{}
			children[name] = folder
		}
		children = folder.Folders
	}
	return children, nil
}

func editableProjectFolder(folders map[string]FsFolder, path []string) (map[string]FsFolder, FsFolder, error) {
	if err := validateFolderPath(path); err != nil {
		return nil, FsFolder{}, err
	}
	parent, err := folderChildren(folders, path[:len(path)-1])
	if err != nil {
		return nil, FsFolder{}, err
	}
	folder, ok := parent[path[len(path)-1]]
	if !ok {
		return nil, FsFolder{}, ErrNotFound
	}
	if len(path) == 1 || folder.IsSystem || (len(path) == 2 && path[0] == "视频" && path[1] == "正片镜头") {
		return nil, FsFolder{}, ErrFolderProtected
	}
	return parent, folder, nil
}

func projectFolderDepth(folder FsFolder) int {
	depth := 1
	for _, child := range folder.Folders {
		if next := 1 + projectFolderDepth(child); next > depth {
			depth = next
		}
	}
	return depth
}

// All directory/file changes lock the same project row, including uploads and
// deletion, so a stale JSON tree cannot overwrite another operation's result.
func (s *Store) mutateProjectFolders(ctx context.Context, userID int64, projectID string, mutate func(*Project) error) (*Project, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	p, err := s.scanProject(tx.QueryRow(ctx, `SELECT public_id,user_id,name,description,is_default,trashed_at,folders_json,created_at,updated_at FROM projects WHERE public_id=$1 AND user_id=$2 AND trashed_at IS NULL FOR UPDATE`, projectID, userID))
	if err != nil {
		return nil, err
	}
	if err := mutate(p); err != nil {
		return nil, err
	}
	raw, err := marshalFolders(p.Folders)
	if err != nil {
		return nil, err
	}
	if err := tx.QueryRow(ctx, `UPDATE projects SET folders_json=$1::jsonb,updated_at=NOW() WHERE public_id=$2 AND user_id=$3 AND trashed_at IS NULL RETURNING updated_at`, string(raw), projectID, userID).Scan(&p.UpdatedAt); err != nil {
		return nil, err
	}
	p.FileCount, p.SizeBytes = countProjectStats(p.Folders)
	return p, tx.Commit(ctx)
}

func (s *Store) CreateProjectFolder(ctx context.Context, userID int64, projectID string, parentPath []string, name string) (*FsFolder, []string, error) {
	if err := validateFolderPath(parentPath); err != nil {
		return nil, nil, err
	}
	if len(parentPath) >= 12 {
		return nil, nil, ErrFolderInput
	}
	if err := validateFolderName(name); err != nil {
		return nil, nil, err
	}
	folder := FsFolder{Folders: map[string]FsFolder{}, Items: []FsItem{}}
	_, err := s.mutateProjectFolders(ctx, userID, projectID, func(p *Project) error {
		parent, err := folderChildren(p.Folders, parentPath)
		if err != nil {
			return err
		}
		if _, ok := parent[name]; ok {
			return ErrFolderExists
		}
		parent[name] = folder
		return nil
	})
	return &folder, append(append([]string{}, parentPath...), name), err
}

func (s *Store) RenameProjectFolder(ctx context.Context, userID int64, projectID string, path []string, name string) (*FsFolder, []string, error) {
	if err := validateFolderName(name); err != nil {
		return nil, nil, err
	}
	var folder FsFolder
	_, err := s.mutateProjectFolders(ctx, userID, projectID, func(p *Project) error {
		parent, current, err := editableProjectFolder(p.Folders, path)
		if err != nil {
			return err
		}
		folder = current
		old := path[len(path)-1]
		if name == old {
			return nil
		}
		if _, ok := parent[name]; ok {
			return ErrFolderExists
		}
		delete(parent, old)
		parent[name] = current
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	return &folder, append(append([]string{}, path[:len(path)-1]...), name), nil
}

func (s *Store) MoveProjectFolder(ctx context.Context, userID int64, projectID string, path, destination []string) (*FsFolder, []string, error) {
	if err := validateFolderPath(path); err != nil {
		return nil, nil, err
	}
	if err := validateFolderPath(destination); err != nil {
		return nil, nil, err
	}
	if len(destination) >= 12 {
		return nil, nil, ErrFolderInput
	}
	if len(destination) >= len(path) {
		same := true
		for i := range path {
			if destination[i] != path[i] {
				same = false
				break
			}
		}
		if same {
			return nil, nil, ErrFolderInput
		}
	}
	var folder FsFolder
	_, err := s.mutateProjectFolders(ctx, userID, projectID, func(p *Project) error {
		parent, current, err := editableProjectFolder(p.Folders, path)
		if err != nil {
			return err
		}
		if len(destination)+projectFolderDepth(current) > 12 {
			return ErrFolderInput
		}
		target, err := folderChildren(p.Folders, destination)
		if err != nil {
			return err
		}
		name := path[len(path)-1]
		if _, ok := target[name]; ok {
			return ErrFolderExists
		}
		delete(parent, name)
		target[name] = current
		folder = current
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	return &folder, append(append([]string{}, destination...), path[len(path)-1]), nil
}

func (s *Store) DeleteProjectFolder(ctx context.Context, userID int64, projectID string, path []string) error {
	_, err := s.mutateProjectFolders(ctx, userID, projectID, func(p *Project) error {
		parent, folder, err := editableProjectFolder(p.Folders, path)
		if err != nil {
			return err
		}
		if len(folder.Items) > 0 || len(folder.Folders) > 0 {
			return ErrFolderNotEmpty
		}
		delete(parent, path[len(path)-1])
		return nil
	})
	return err
}

type ProjectAssetMatch struct {
	Item       FsItem
	FolderPath []string
}

func (s *Store) SearchProjectAssets(ctx context.Context, userID int64, projectID, typ, keyword string) ([]ProjectAssetMatch, error) {
	p, err := s.GetProject(ctx, userID, projectID)
	if err != nil {
		return nil, err
	}
	if p.Trashed {
		return nil, ErrNotFound
	}
	keyword = strings.ToLower(strings.TrimSpace(keyword))
	out := make([]ProjectAssetMatch, 0)
	var walk func(map[string]FsFolder, []string)
	walk = func(folders map[string]FsFolder, path []string) {
		names := make([]string, 0, len(folders))
		for name := range folders {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			folder := folders[name]
			next := append(append([]string{}, path...), name)
			for _, item := range folder.Items {
				if (typ == "" || item.Type == typ) && (keyword == "" || strings.Contains(strings.ToLower(item.Name), keyword) || strings.Contains(strings.ToLower(item.ID), keyword) || strings.Contains(strings.ToLower(item.SourceTask), keyword)) {
					out = append(out, ProjectAssetMatch{Item: item, FolderPath: next})
				}
			}
			walk(folder.Folders, next)
		}
	}
	walk(p.Folders, nil)
	return out, nil
}
