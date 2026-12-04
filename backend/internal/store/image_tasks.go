package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

type ImageResult struct {
	ID          string `json:"id"`
	URL         string `json:"url"`
	DownloadURL string `json:"downloadUrl,omitempty"`
	MimeType    string `json:"mimeType"`
	Width       int    `json:"width"`
	Height      int    `json:"height"`
	SizeBytes   int64  `json:"sizeBytes,omitempty"`
}
type ImageTask struct {
	ID                string          `json:"id"`
	UserID            int64           `json:"-"`
	InternalID        int64           `json:"-"`
	Kind              string          `json:"kind"`
	Title             string          `json:"title"`
	Mode              string          `json:"mode"`
	Status            string          `json:"status"`
	Progress          int             `json:"progress"`
	Prompt            string          `json:"prompt"`
	ImageParams       ImageParams     `json:"imageParams"`
	Results           []ImageResult   `json:"results"`
	ProjectID         string          `json:"projectId"`
	CanvasContext     *CanvasContext  `json:"canvasContext,omitempty"`
	Cost              float64         `json:"cost"`
	RefundAmount      float64         `json:"refundAmount"`
	ThumbURL          string          `json:"thumbUrl"`
	DownloadURL       string          `json:"downloadUrl"`
	DeliveryStatus    string          `json:"deliveryStatus"`
	CanCancel         bool            `json:"canCancel"`
	ReviewRequired    bool            `json:"reviewRequired"`
	FailureReason     string          `json:"failureReason"`
	SavedToProject    bool            `json:"savedToProject"`
	ClientRequestID   string          `json:"clientRequestId"`
	CreatedAt         time.Time       `json:"createdAt"`
	UpdatedAt         time.Time       `json:"updatedAt"`
	BaseURL           string          `json:"-"`
	PricingRevision   string          `json:"-"`
	ClaimToken        string          `json:"-"`
	SpoolPath         string          `json:"-"`
	ProviderRequestID string          `json:"-"`
	Usage             json.RawMessage `json:"-"`
	Deadline          *time.Time      `json:"-"`
}
type ImageTaskCreated struct {
	Task        *ImageTask `json:"task"`
	OrderID     string     `json:"orderId"`
	Balance     float64    `json:"balance"`
	AlreadyDone bool       `json:"alreadyDone"`
}

func imageRequestHash(in ImageTaskInput) string {
	// The confirmed price revision is not content identity: a replay must find
	// its original task even when an administrator has since changed prices.
	in.PricingRevision = ""
	raw, _ := json.Marshal(in)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
func (s *Store) CreateImageTask(ctx context.Context, userID int64, in ImageTaskInput) (*ImageTaskCreated, error) {
	in.Prompt = strings.TrimSpace(in.Prompt)
	in.Title = strings.TrimSpace(in.Title)
	in.ClientRequestID = strings.TrimSpace(in.ClientRequestID)
	if utf8.RuneCountInString(in.Prompt) < 1 || utf8.RuneCountInString(in.Prompt) > 4000 || utf8.RuneCountInString(in.Title) > 128 || !directorIDPattern.MatchString(in.ProjectID) || len(in.ClientRequestID) < 8 || len(in.ClientRequestID) > 128 {
		return nil, invalidImageRequest("请填写有效提示词、项目和创作请求编号")
	}
	if err := ValidateImageParams(&in.ImageParams); err != nil {
		return nil, invalidImageRequest(err.Error())
	}
	in.ModelCode = in.ModelID
	if err := validateCanvasContext(in.ProjectID, in.CanvasContext); err != nil {
		return nil, err
	}
	hash := imageRequestHash(in)
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err = lockTrash(ctx, tx, userID); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, fmt.Sprintf("sub2video:%d:%s", userID, in.ClientRequestID)); err != nil {
		return nil, err
	}
	var existingID, existingOrder, existingHash string
	err = tx.QueryRow(ctx, `SELECT t.public_id,o.public_id,t.image_request_hash FROM consumption_orders o JOIN generation_tasks t ON t.id=o.task_id WHERE o.user_id=$1 AND o.client_request_id=$2`, userID, in.ClientRequestID).Scan(&existingID, &existingOrder, &existingHash)
	if err == nil {
		scoped := *s
		scoped.routeTx = tx
		if err = scoped.TaskAvailable(ctx, userID, existingID); err != nil {
			if errors.Is(err, ErrNotFound) {
				return nil, ErrTaskRemoved
			}
			return nil, err
		}
		if hash != existingHash {
			return nil, ErrImageRequestConflict
		}
		var balance float64
		if err = tx.QueryRow(ctx, `SELECT balance::float8 FROM wallets WHERE user_id=$1`, userID).Scan(&balance); err != nil {
			return nil, err
		}
		if err = tx.Commit(ctx); err != nil {
			return nil, err
		}
		task, e := s.GetImageTask(ctx, userID, existingID)
		return &ImageTaskCreated{Task: task, OrderID: existingOrder, Balance: balance, AlreadyDone: true}, e
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	var projectInternal int64
	if err = tx.QueryRow(ctx, `SELECT id FROM projects WHERE public_id=$1 AND user_id=$2 AND trashed_at IS NULL AND purged_at IS NULL FOR UPDATE`, in.ProjectID, userID).Scan(&projectInternal); errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('sub2video:image-settings'))`); err != nil {
		return nil, err
	}
	scoped := *s
	scoped.routeTx = tx
	_, total, revision, err := scoped.ResolveImagePrice(ctx, userID, &in.ImageParams)
	if err != nil {
		return nil, err
	}
	if in.PricingRevision != revision {
		return nil, ErrImageConflict
	}
	if in.Preflight != nil {
		if err = in.Preflight(ctx, &scoped); err != nil {
			return nil, err
		}
	}
	cfg, err := scoped.GetImageSettings(ctx)
	if err != nil {
		return nil, err
	}
	var balance float64
	if err = tx.QueryRow(ctx, `SELECT balance::float8 FROM wallets WHERE user_id=$1 FOR UPDATE`, userID).Scan(&balance); err != nil {
		return nil, err
	}
	if balance < total {
		return nil, ErrImageInsufficientBalance
	}
	if in.Title == "" {
		r := []rune(in.Prompt)
		if len(r) > 24 {
			r = r[:24]
		}
		in.Title = string(r)
	}
	taskID, orderID, ledgerID := NewTaskID(), NewOrderID(), NewLedgerID()
	paramRaw, _ := json.Marshal(in.ImageParams)
	sourceRaw, _ := json.Marshal(in.SourceMeta)
	inputRaw, _ := json.Marshal(in)
	retailRaw, _ := json.Marshal(map[string]any{"basis": "image", "pricePerImage": total, "count": 1, "total": total, "revision": revision, "currency": "CNY"})
	executionRaw, _ := json.Marshal(map[string]any{"adapterCode": "openai_images_v1", "baseUrl": cfg.BaseURL, "apiModelCode": in.ModelID, "pricingRevision": revision})
	var id int64
	err = tx.QueryRow(ctx, `INSERT INTO generation_tasks(public_id,user_id,title,workflow,status,progress,duration_sec,resolution,cost,prompt,source_meta,execution_mode,execution_type,task_kind,image_params,image_request_hash,input_snapshot,retail_snapshot,execution_snapshot,model_code,model_public_id,mode_public_id,supplier_code,client_request_id,consumption_order_public_id,project_public_id)
 VALUES($1,$2,$3,'图片创作','queued',0,0,$4,$5,$6,$7::jsonb,'image_api','api','image',$8::jsonb,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13,$13,'image','image_api',$14,$15,$16) RETURNING id`, taskID, userID, in.Title, in.Size, total, in.Prompt, string(sourceRaw), string(paramRaw), hash, string(inputRaw), string(retailRaw), string(executionRaw), in.ModelID, in.ClientRequestID, orderID, in.ProjectID).Scan(&id)
	if err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `UPDATE wallets SET balance=balance-$1,version=version+1,updated_at=NOW() WHERE user_id=$2`, total, userID); err != nil {
		return nil, err
	}
	balance -= total
	if _, err = tx.Exec(ctx, `INSERT INTO wallet_ledger(public_id,user_id,type,amount,balance_after,ref_type,ref_id,description) VALUES($1,$2,'task_charge',$3,$4,'order',$5,$6)`, ledgerID, userID, -total, balance, orderID, "图片创作 · "+in.Title); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `UPDATE generation_tasks SET ledger_public_id=$1 WHERE id=$2`, ledgerID, id); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO consumption_orders(public_id,user_id,task_id,client_request_id,amount,currency,status,retail_snapshot,cost_snapshot,execution_snapshot,paid_at) VALUES($1,$2,$3,$4,$5,'CNY','paid',$6::jsonb,'{}'::jsonb,$7::jsonb,NOW())`, orderID, userID, id, in.ClientRequestID, total, string(retailRaw), string(executionRaw)); err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	task, err := s.GetImageTask(ctx, userID, taskID)
	return &ImageTaskCreated{Task: task, OrderID: orderID, Balance: balance}, err
}

const imageTaskSelect = `SELECT t.id,t.public_id,t.user_id,t.title,t.status,t.progress,t.prompt,t.image_params,t.image_results,COALESCE(t.project_public_id,''),t.cost::float8,t.saved_to_project,t.submit_started,t.submit_uncertain,t.fail_reason,t.client_request_id,t.created_at,t.updated_at,t.execution_snapshot,
 COALESCE((SELECT SUM(amount)::float8 FROM wallet_ledger WHERE user_id=t.user_id AND ref_type='task' AND ref_id=t.public_id AND type='task_refund'),0),t.image_spool_path,t.provider_request_id,t.cost_snapshot,t.execution_deadline
 FROM generation_tasks t `

func scanImageTask(row interface{ Scan(...any) error }) (*ImageTask, error) {
	var t ImageTask
	var params, results, execution []byte
	var status string
	var started, uncertain bool
	err := row.Scan(&t.InternalID, &t.ID, &t.UserID, &t.Title, &status, &t.Progress, &t.Prompt, &params, &results, &t.ProjectID, &t.Cost, &t.SavedToProject, &started, &uncertain, &t.FailureReason, &t.ClientRequestID, &t.CreatedAt, &t.UpdatedAt, &execution, &t.RefundAmount, &t.SpoolPath, &t.ProviderRequestID, &t.Usage, &t.Deadline)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(params, &t.ImageParams); err != nil {
		return nil, err
	}
	if err = json.Unmarshal(results, &t.Results); err != nil {
		return nil, err
	}
	var ex struct {
		BaseURL  string `json:"baseUrl"`
		Revision string `json:"pricingRevision"`
	}
	_ = json.Unmarshal(execution, &ex)
	t.BaseURL, t.PricingRevision = ex.BaseURL, ex.Revision
	t.Kind = "image"
	t.Mode = "图片创作"
	t.Status = statusCN(status)
	t.CanCancel = (status == "queued" || status == "running") && !started && !uncertain
	t.ReviewRequired = uncertain
	t.DeliveryStatus = "not_ready"
	if t.Results == nil {
		t.Results = []ImageResult{}
	}
	if status == "completed" && len(t.Results) > 0 {
		t.DeliveryStatus = "ready"
		t.ThumbURL = t.Results[0].URL
		t.DownloadURL = t.Results[0].URL
	}
	return &t, nil
}
func (s *Store) GetImageTask(ctx context.Context, userID int64, id string) (*ImageTask, error) {
	task, err := scanImageTask(s.Pool.QueryRow(ctx, imageTaskSelect+`WHERE t.public_id=$1 AND t.user_id=$2 AND t.task_kind='image'`, id, userID))
	if err != nil {
		return nil, err
	}
	project, canvas, err := s.readCanvasContext(ctx, userID, id)
	if err != nil {
		return nil, err
	}
	task.ProjectID = project
	task.CanvasContext = canvas
	return task, nil
}
func (s *Store) ListImageTasks(ctx context.Context, userID int64, status, keyword, requestID string, page, pageSize int) ([]ImageTask, int, map[string]int, error) {
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 100 {
		pageSize = 100
	}
	filter := `WHERE t.user_id=$1 AND t.task_kind='image' AND t.trashed_at IS NULL AND t.purged_at IS NULL AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.public_id=` + taskProjectSQL("t.") + ` AND p.user_id=t.user_id AND (p.trashed_at IS NOT NULL OR p.purged_at IS NOT NULL)) AND ($2='' OR STRPOS(LOWER(t.title),LOWER($2))>0 OR STRPOS(LOWER(t.public_id),LOWER($2))>0) AND ($3='' OR t.client_request_id=$3)`
	args := []any{userID, strings.TrimSpace(keyword), requestID}
	counts := map[string]int{"全部": 0, "排队中": 0, "生成中": 0, "已完成": 0, "失败": 0}
	rows, err := s.Pool.Query(ctx, `SELECT t.status,COUNT(*) FROM generation_tasks t `+filter+` GROUP BY t.status`, args...)
	if err != nil {
		return nil, 0, nil, err
	}
	for rows.Next() {
		var st string
		var n int
		if err = rows.Scan(&st, &n); err != nil {
			rows.Close()
			return nil, 0, nil, err
		}
		counts[statusCN(st)] += n
		counts["全部"] += n
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, 0, nil, err
	}
	total := counts["全部"]
	if status != "" && status != "全部" {
		filter += ` AND t.status=$4`
		args = append(args, statusDB(status))
		total = counts[statusCN(statusDB(status))]
	}
	query := imageTaskSelect + filter + fmt.Sprintf(` ORDER BY t.updated_at DESC,t.id DESC LIMIT %d OFFSET %d`, pageSize, (page-1)*pageSize)
	rows, err = s.Pool.Query(ctx, query, args...)
	if err != nil {
		return nil, 0, nil, err
	}
	defer rows.Close()
	items := []ImageTask{}
	for rows.Next() {
		t, e := scanImageTask(rows)
		if e != nil {
			return nil, 0, nil, e
		}
		items = append(items, *t)
	}
	return items, total, counts, rows.Err()
}
func (s *Store) TaskKind(ctx context.Context, id string) (string, error) {
	var kind string
	err := s.Pool.QueryRow(ctx, `SELECT task_kind FROM generation_tasks WHERE public_id=$1`, id).Scan(&kind)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	return kind, err
}

// ClaimImageTask serializes dispatch across processes. A synchronous upstream
// call gets one bounded lease, and a lost response is never blindly retried.
func (s *Store) ClaimImageTask(ctx context.Context) (*ImageTask, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('sub2video:image-worker'))`); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `UPDATE generation_tasks SET submit_uncertain=TRUE,upstream_status='SUBMIT_UNKNOWN',fail_reason='图片提交结果待核对',updated_at=NOW() WHERE task_kind='image' AND status='running' AND submit_started AND NOT submit_uncertain AND upstream_status<>'WAITING_STORAGE' AND claim_expires_at<NOW()`); err != nil {
		return nil, err
	}
	var active bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM generation_tasks WHERE task_kind='image' AND status='running' AND NOT submit_uncertain AND claim_expires_at>NOW())`).Scan(&active); err != nil {
		return nil, err
	}
	if active {
		if err = tx.Commit(ctx); err != nil {
			return nil, err
		}
		return nil, ErrNotFound
	}
	var id int64
	err = tx.QueryRow(ctx, `SELECT id FROM generation_tasks WHERE task_kind='image' AND NOT submit_uncertain AND (next_poll_at IS NULL OR next_poll_at<=NOW()) AND (status='queued' OR(status='running' AND claim_expires_at<NOW() AND (NOT submit_started OR(upstream_status='WAITING_STORAGE' AND image_spool_path<>'')))) ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1`).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		if err = tx.Commit(ctx); err != nil {
			return nil, err
		}
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	token := NewPublicID()
	if _, err = tx.Exec(ctx, `UPDATE generation_tasks SET status='running',progress=GREATEST(progress,5),claim_token=$2,claimed_at=NOW(),claim_expires_at=NOW()+INTERVAL '8 minutes',upstream_status=CASE WHEN image_spool_path<>'' THEN 'WAITING_STORAGE' ELSE 'PREPARING' END,updated_at=NOW() WHERE id=$1`, id, token); err != nil {
		return nil, err
	}
	t, err := scanImageTask(tx.QueryRow(ctx, imageTaskSelect+`WHERE t.id=$1`, id))
	if err != nil {
		return nil, err
	}
	t.ClaimToken = token
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return t, nil
}
func (s *Store) StartImageSubmit(ctx context.Context, t *ImageTask) error {
	tag, err := s.Pool.Exec(ctx, `UPDATE generation_tasks SET submit_started=TRUE,submit_started_at=NOW(),upstream_status='SUBMITTING',progress=15,updated_at=NOW() WHERE id=$1 AND task_kind='image' AND status='running' AND claim_token=$2 AND NOT submit_started AND NOT submit_uncertain AND claim_expires_at>NOW()`, t.InternalID, t.ClaimToken)
	if err == nil && tag.RowsAffected() != 1 {
		return ErrNotFound
	}
	return err
}
func (s *Store) ImageSubmissionUnknown(ctx context.Context, t *ImageTask, requestID string) error {
	_, err := s.Pool.Exec(ctx, `UPDATE generation_tasks SET submit_uncertain=TRUE,upstream_status='SUBMIT_UNKNOWN',provider_request_id=$3,fail_reason='图片提交结果待核对，请勿重复生成',updated_at=NOW() WHERE id=$1 AND claim_token=$2 AND status='running'`, t.InternalID, t.ClaimToken, requestID)
	return err
}
func (s *Store) CompleteImageTask(ctx context.Context, t *ImageTask, results []ImageResult, usage json.RawMessage, requestID string) error {
	if len(results) != 1 {
		return errors.New("图片结果数量不正确")
	}
	raw, _ := json.Marshal(results)
	if len(usage) == 0 {
		usage = []byte(`{}`)
	}
	// Keep the spool pointer until filesystem deletion succeeds. A crash after
	// this commit must leave enough durable information for cleanup to resume.
	tag, err := s.Pool.Exec(ctx, `UPDATE generation_tasks SET status='completed',progress=100,upstream_status='SUCCESS',image_results=$3::jsonb,result_oss_url=$4,thumb_url=$4,provider_request_id=$5,cost_snapshot=$6::jsonb,completed_at=NOW(),claim_expires_at=NULL,claimed_at=NULL,submit_uncertain=FALSE,fail_reason='',updated_at=NOW() WHERE id=$1 AND claim_token=$2 AND status='running'`, t.InternalID, t.ClaimToken, string(raw), results[0].URL, requestID, string(usage))
	if err == nil && tag.RowsAffected() != 1 {
		return ErrNotFound
	}
	return err
}

func (s *Store) StageImageResult(ctx context.Context, t *ImageTask, spool string, result ImageResult, usage json.RawMessage, requestID string) error {
	raw, _ := json.Marshal([]ImageResult{result})
	if len(usage) == 0 {
		usage = []byte(`{}`)
	}
	tag, err := s.Pool.Exec(ctx, `UPDATE generation_tasks SET image_spool_path=$3,image_results=$4::jsonb,cost_snapshot=$5::jsonb,provider_request_id=$6,upstream_status='WAITING_STORAGE',progress=90,execution_deadline=NOW()+INTERVAL '1 hour',updated_at=NOW() WHERE id=$1 AND claim_token=$2 AND status='running'`, t.InternalID, t.ClaimToken, spool, string(raw), string(usage), requestID)
	if err == nil && tag.RowsAffected() != 1 {
		return ErrNotFound
	}
	return err
}
func (s *Store) RetryImageStorage(ctx context.Context, t *ImageTask) error {
	_, err := s.Pool.Exec(ctx, `UPDATE generation_tasks SET claim_expires_at=NOW(),next_poll_at=NOW()+INTERVAL '15 seconds',fail_reason='图片交付暂不可用，正在重试',updated_at=NOW() WHERE id=$1 AND claim_token=$2 AND status='running' AND image_spool_path<>''`, t.InternalID, t.ClaimToken)
	return err
}

func (s *Store) ClearFailedImageSpool(ctx context.Context, t *ImageTask) error {
	_, err := s.Pool.Exec(ctx, `UPDATE generation_tasks SET image_spool_path='' WHERE id=$1 AND claim_token=$2 AND status='failed'`, t.InternalID, t.ClaimToken)
	return err
}

type ImageSpoolCleanup struct {
	TaskID   int64
	PublicID string
	Path     string
}

// PendingImageSpoolCleanup reads only registered task-owned files. Active and
// review-held results are kept available for delivery; no disk scan is needed.
func (s *Store) PendingImageSpoolCleanup(ctx context.Context, limit int) ([]ImageSpoolCleanup, error) {
	if limit < 1 || limit > 100 {
		limit = 20
	}
	rows, err := s.Pool.Query(ctx, `SELECT id,public_id,image_spool_path FROM generation_tasks
WHERE task_kind='image' AND status IN ('completed','failed','cancelled')
AND NOT submit_uncertain AND image_spool_path<>'' ORDER BY updated_at,id LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ImageSpoolCleanup{}
	for rows.Next() {
		var item ImageSpoolCleanup
		if err := rows.Scan(&item.TaskID, &item.PublicID, &item.Path); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) FinishImageSpoolCleanup(ctx context.Context, item ImageSpoolCleanup, removed bool) error {
	// The expected path and terminal-state fence also make concurrent trash
	// cleanup harmless. Failed removals rotate behind other pending files.
	_, err := s.Pool.Exec(ctx, `UPDATE generation_tasks
SET image_spool_path=CASE WHEN $3 THEN '' ELSE image_spool_path END,updated_at=NOW()
WHERE id=$1 AND task_kind='image' AND image_spool_path=$2
AND status IN ('completed','failed','cancelled') AND NOT submit_uncertain`, item.TaskID, item.Path, removed)
	return err
}
