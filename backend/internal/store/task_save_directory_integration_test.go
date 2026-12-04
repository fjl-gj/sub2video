package store

import (
	"errors"
	"reflect"
	"testing"
)

func TestTaskSaveSelectedDirectoryIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	other := newIntegrationUser(t, env, 100)
	project, err := env.store.CreateProject(env.ctx, user.ID, "目录保存目标", "", false)
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := env.store.CreateProject(env.ctx, other.ID, "其他账号目录", "", false)
	if err != nil {
		t.Fatal(err)
	}
	_, episodePath, err := env.store.CreateProjectFolder(env.ctx, user.ID, project.ID, []string{"视频"}, "EP001")
	if err != nil {
		t.Fatal(err)
	}
	_, chosenPath, err := env.store.CreateProjectFolder(env.ctx, user.ID, project.ID, episodePath, "已选镜头")
	if err != nil {
		t.Fatal(err)
	}
	createTask := func(id string) {
		t.Helper()
		if _, err := env.pool.Exec(env.ctx, `INSERT INTO generation_tasks
(public_id,user_id,title,workflow,status,progress,duration_sec,resolution,cost,result_oss_url)
VALUES ($1,$2,'目录保存镜头','文生视频','completed',100,5,'768P',1,'https://objects.example.test/existing-video.mp4')`, id, user.ID); err != nil {
			t.Fatal(err)
		}
	}
	const selectedTask = "tsk_selected_directory"
	createTask(selectedTask)
	item, path, err := env.store.SaveTaskToProject(env.ctx, user.ID, selectedTask, project.ID, chosenPath)
	if err != nil || !reflect.DeepEqual(path, chosenPath) || item == nil {
		t.Fatalf("selected nested directory was not retained: item=%+v path=%v err=%v", item, path, err)
	}
	if item.RemoteURL != "https://objects.example.test/existing-video.mp4" {
		t.Fatalf("saving the asset must preserve the persisted object reference: %+v", item)
	}
	// Repeating the action preserves the first destination; it is not a move or copy.
	again, originalPath, err := env.store.SaveTaskToProject(env.ctx, user.ID, selectedTask, project.ID, []string{"视频", "正片镜头"})
	if err != nil || again == nil || again.ID != item.ID || !reflect.DeepEqual(originalPath, chosenPath) {
		t.Fatalf("save replay changed the saved destination: item=%+v path=%v err=%v", again, originalPath, err)
	}
	detail, err := env.store.GetClientTaskDetail(env.ctx, user.ID, selectedTask)
	if err != nil || detail.SavedDestination == nil || !reflect.DeepEqual(detail.SavedDestination.FolderPath, chosenPath) {
		t.Fatalf("reload lost the actual saved location: detail=%+v err=%v", detail, err)
	}
	savedProject, err := env.store.GetProject(env.ctx, user.ID, project.ID)
	if err != nil || savedProject.FileCount != 1 {
		t.Fatalf("repeated save created a duplicate: project=%+v err=%v", savedProject, err)
	}
	for _, tc := range []struct {
		name    string
		project string
		path    []string
	}{
		{"missing", project.ID, []string{"视频", "不存在"}},
		{"root", project.ID, []string{}},
		{"traversal", project.ID, []string{"视频", ".."}},
		{"foreign_project", foreign.ID, []string{"视频", "正片镜头"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			taskID := "tsk_save_invalid_" + tc.name
			createTask(taskID)
			if _, _, err := env.store.SaveTaskToProject(env.ctx, user.ID, taskID, tc.project, tc.path); err == nil {
				t.Fatal("invalid or foreign destination was accepted")
			}
			var saved bool
			if err := env.pool.QueryRow(env.ctx, `SELECT saved_to_project FROM generation_tasks WHERE public_id=$1`, taskID).Scan(&saved); err != nil || saved {
				t.Fatalf("rejected save mutated the task: saved=%v err=%v", saved, err)
			}
		})
	}
	if _, _, err := env.store.SaveTaskToProject(env.ctx, other.ID, selectedTask, foreign.ID, []string{"视频", "正片镜头"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another account accessed the task: %v", err)
	}
}
