package worker

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/provider/autodl"
	"github.com/sbu2video/backend/internal/provider/video"
	"github.com/sbu2video/backend/internal/routing"
	"github.com/sbu2video/backend/internal/storage/blob"
	"github.com/sbu2video/backend/internal/store"
)

type Runner struct {
	Store    *store.Store
	Cfg      config.Config
	Adapters *video.Registry
}

var defaultVideoAdapters = video.NewRegistry(autodl.NewH3Adapter())

func (r *Runner) adapterRegistry() *video.Registry {
	if r.Adapters != nil {
		return r.Adapters
	}
	return defaultVideoAdapters
}

func (r *Runner) resolveAdapter(code string, fallbackDefault bool) (video.Adapter, error) {
	if code == "" && fallbackDefault {
		code = autodl.H3AdapterCode
	}
	adapter, ok := r.adapterRegistry().Get(code)
	if !ok {
		return nil, fmt.Errorf("不支持的锁定供给适配器: %s", code)
	}
	return adapter, nil
}

func (r *Runner) resolveSupplierCredentials(ctx context.Context, supplierCode string) (video.Credentials, error) {
	token, err := r.Store.ResolveSupplierToken(ctx, r.Cfg.SecretKey, supplierCode, r.Cfg.AutoDLToken)
	if err != nil || token == "" {
		return video.Credentials{}, fmt.Errorf("锁定供应商凭据尚未配置")
	}
	baseURL := r.Cfg.AutoDLBaseURL
	authHeader := "Authorization"
	if supplier, supplierErr := r.Store.GetSupplierByCode(ctx, supplierCode); supplierErr == nil {
		if supplier.BaseURL != "" {
			baseURL = supplier.BaseURL
		}
		if supplier.AuthHeader != "" {
			authHeader = supplier.AuthHeader
		}
	}
	if baseURL == "" {
		baseURL = r.Cfg.AutoDLBaseURL
	}
	return video.Credentials{
		BaseURL:    baseURL,
		Token:      token,
		AuthHeader: authHeader,
	}, nil
}

// submitUncertainError means the request may have crossed the provider
// boundary. It must never enter the normal refund/retry path automatically.
type submitUncertainError struct {
	err               error
	providerRequestID string
}

func (e submitUncertainError) Error() string { return e.err.Error() }
func (e submitUncertainError) Unwrap() error { return e.err }

func Start(ctx context.Context, st *store.Store, cfg config.Config, interval time.Duration) <-chan struct{} {
	r := &Runner{Store: st, Cfg: cfg}
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		runProviderQueue(ctx, ticker.C, cfg.WorkerConcurrency(), r.pendingTasks, r.processTask)
	}()
	return done
}

func (r *Runner) pendingTasks(ctx context.Context) ([]store.ProviderTask, error) {
	if err := r.Store.RecoverExpiredProviderSubmissions(ctx); err != nil {
		return nil, err
	}
	if err := r.Store.AdvanceSimulatedTasks(ctx); err != nil {
		return nil, err
	}
	return r.Store.ListPendingProviderTasks(ctx, 30)
}

func (r *Runner) Tick(ctx context.Context) error {
	tasks, err := r.pendingTasks(ctx)
	if err != nil {
		return err
	}
	var running sync.WaitGroup
	slots := make(chan struct{}, r.Cfg.WorkerConcurrency())
	for _, task := range tasks {
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			running.Wait()
			return ctx.Err()
		}
		running.Add(1)
		go func(task store.ProviderTask) {
			defer running.Done()
			defer func() { <-slots }()
			if ctx.Err() == nil {
				r.processTask(ctx, &task)
			}
		}(task)
	}
	running.Wait()
	return ctx.Err()
}

func (r *Runner) processTask(ctx context.Context, t *store.ProviderTask) {
	if t.UpstreamTaskID != "" {
		pollCtx, cancel := context.WithTimeout(ctx, 100*time.Second)
		defer cancel()
		claimed, claimToken, claimErr := r.Store.ClaimTaskForPollWithToken(pollCtx, t.ID)
		if claimErr != nil {
			log.Printf("claim poll %s: %v", t.PublicID, claimErr)
			return
		}
		if !claimed {
			return
		}
		t.ClaimToken = claimToken
		if t.ExecutionDeadline != nil && time.Now().After(*t.ExecutionDeadline) {
			// Make one final read of the accepted request. Completion and a
			// verified supplier failure follow their normal delivery/refund paths.
			if err := r.poll(pollCtx, t); err != nil {
				log.Printf("final poll %s: %v", t.PublicID, err)
			}
			finalCtx, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer stop()
			if err := r.Store.HoldTaskForExecutionReview(finalCtx, t.ID, claimToken); err != nil {
				log.Printf("hold overdue task %s: %v", t.PublicID, err)
			}
			return
		}
		if err := r.poll(pollCtx, t); err != nil {
			log.Printf("poll %s: %v", t.PublicID, err)
			// Transient poll failures release the lease and back off. The
			// deadline check above makes a final query and then requests review.
			backoff := time.Duration(1<<minInt(t.PollAttempts, 5)) * time.Second
			if retryErr := r.Store.RecordProviderPollFailureWithToken(ctx, t.ID, err.Error(), backoff, claimToken); retryErr != nil {
				log.Printf("record poll failure %s: %v", t.PublicID, retryErr)
			}
		}
		return
	}
	claimed, claimToken, err := r.Store.ClaimTaskForDispatchWithToken(ctx, t.ID)
	if err != nil {
		log.Printf("claim dispatch %s: %v", t.PublicID, err)
		return
	}
	if !claimed {
		return
	}
	t.ClaimToken = claimToken
	if t.ExecutionDeadline != nil && time.Now().After(*t.ExecutionDeadline) {
		if timeoutErr := r.Store.FailTaskUpstreamWithToken(ctx, t.ID, "任务执行超时", claimToken); timeoutErr != nil {
			log.Printf("timeout %s: %v", t.PublicID, timeoutErr)
		}
		return
	}
	if err := r.dispatchLockedOffering(ctx, t, claimToken); err != nil {
		log.Printf("dispatch %s: %v", t.PublicID, err)
		var uncertain submitUncertainError
		if errors.As(err, &uncertain) {
			// Persist the uncertainty even when shutdown cancelled the parent
			// request, with a short bound. A database outage is recovered by
			// the expired-submit sweep on the next healthy worker tick.
			finalizeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			unknownErr := r.Store.MarkTaskSubmissionUnknownWithRequestID(finalizeCtx, t.ID, err.Error(), claimToken, uncertain.providerRequestID)
			cancel()
			if unknownErr != nil {
				log.Printf("mark submit unknown %s: %v", t.PublicID, unknownErr)
			}
		} else {
			_ = r.Store.FailTaskUpstreamWithToken(ctx, t.ID, err.Error(), claimToken)
		}
	}
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func (r *Runner) objectStore(ctx context.Context) blob.Store {
	return r.Store.LoadObjectStore(ctx, r.Cfg)
}

func (r *Runner) dispatchLockedOffering(ctx context.Context, t *store.ProviderTask, claimToken string) error {
	if t.SupplierRouteID == "" || (t.ExecutionType == "workflow" && t.UpstreamWorkflowID == "") || (t.ExecutionType == "api" && t.APIModelCode == "") {
		return fmt.Errorf("任务缺少锁定供给")
	}
	adapter, err := r.resolveAdapter(t.AdapterCode, false)
	if err != nil {
		return err
	}
	if !adapter.SupportsExecutionType(t.ExecutionType) {
		if t.ExecutionType == "api" {
			return fmt.Errorf("API 执行适配器未验证，当前不可执行")
		}
		return fmt.Errorf("适配器 %s 不支持执行方式: %s", adapter.Code(), t.ExecutionType)
	}
	creds, err := r.resolveSupplierCredentials(ctx, t.SupplierCode)
	if err != nil {
		return r.Store.MarkTaskWaitingForConfigurationWithToken(ctx, t.ID, "锁定供应商凭据尚未配置", claimToken)
	}
	body, err := buildProviderRequestBody(t)
	if err != nil {
		return err
	}
	inlineMedia := providerSupportsInlineReferences(providerWorkflowCode(t))
	if inlineMedia {
		if err := r.attachInlineReferences(ctx, t, body); err != nil {
			return err
		}
	} else if !isTextCreation(t.ClientWorkflow) {
		storeClient := r.objectStore(ctx)
		if !storeClient.Configured() {
			return r.Store.MarkTaskWaitingForConfigurationWithToken(ctx, t.ID, "对象存储尚未配置，无法提交图片素材", claimToken)
		}
		if err := storeClient.EnsureBucket(ctx); err != nil {
			return r.Store.MarkTaskWaitingForConfigurationWithToken(ctx, t.ID, fmt.Sprintf("对象存储暂不可用: %v", err), claimToken)
		}
		if err := r.attachImageURLs(ctx, storeClient, t, body); err != nil {
			if !strings.Contains(err.Error(), "素材") && !strings.Contains(err.Error(), "首尾帧") && !strings.Contains(err.Error(), "多图") {
				return r.Store.MarkTaskWaitingForConfigurationWithToken(ctx, t.ID, fmt.Sprintf("对象存储暂不可用: %v", err), claimToken)
			}
			return err
		}
	}
	if !inlineMedia {
		if err := r.attachReferenceAudio(ctx, t, body); err != nil {
			return r.Store.MarkTaskWaitingForConfigurationWithToken(ctx, t.ID, fmt.Sprintf("对象存储暂不可用: %v", err), claimToken)
		}
	}
	if err := r.Store.MarkTaskSubmitStarted(ctx, t.ID, claimToken); err != nil {
		return err
	}
	target := providerWorkflowCode(t)
	if t.ExecutionType == "api" {
		target = t.APIModelCode
	}
	res, err := adapter.Submit(ctx, creds, t.ExecutionType, target, t.APIVersion, body)
	if err != nil {
		if video.IsSubmitUncertain(err) {
			var providerErr *video.SubmitError
			if errors.As(err, &providerErr) {
				return submitUncertainError{err: err, providerRequestID: providerErr.ProviderRequestID}
			}
			return submitUncertainError{err: err}
		}
		return err
	}
	if err := r.Store.MarkTaskSubmittedWithToken(ctx, t.ID, res.TaskID, res.Status, claimToken); err != nil {
		// The provider has accepted this request. A failed/ambiguous database
		// write must never fall into automatic refund or a fresh submission.
		log.Printf("accepted submission requires reconciliation task=%s provider_request_id=%s", t.PublicID, res.TaskID)
		return submitUncertainError{err: fmt.Errorf("persist accepted provider submission: %w", err), providerRequestID: res.TaskID}
	}
	log.Printf("submitted %s via locked offering %s", t.PublicID, t.SupplierRouteID)
	return nil
}

func providerWorkflowCode(t *store.ProviderTask) string {
	if t.WorkflowCode != "" {
		return t.WorkflowCode
	}
	return t.UpstreamWorkflowID
}

func buildProviderRequestBody(t *store.ProviderTask) (map[string]any, error) {
	workflowCode := providerWorkflowCode(t)
	resolution, err := routing.MapWorkflowResolutionToUpstream(workflowCode, t.Resolution, t.AspectRatio)
	if err != nil {
		return nil, err
	}
	body := map[string]any{
		"prompt":     t.Prompt,
		"duration":   t.DurationSec,
		"resolution": resolution,
	}
	// Execution parameters are frozen in each task snapshot. A configured seed
	// therefore remains reproducible even when the supplier setup later changes.
	if workflowCode == "minimax_h3_zm_u30" {
		if configured, ok := t.ParameterMapping["seed"]; ok {
			seed, err := u30Seed(configured)
			if err != nil {
				return nil, err
			}
			body["seed"] = seed
		}
	}
	// Workflow contracts express audio through their own accepted fields. Only
	// API executions receive a generic generated-audio switch.
	if t.GenerateAudio && t.ExecutionType == "api" {
		body["generate_audio"] = true
	}
	if omitted, ok := t.ParameterMapping["omit"].([]any); ok {
		for _, value := range omitted {
			if key, ok := value.(string); ok {
				delete(body, key)
			}
		}
	}
	return body, nil
}

func u30Seed(value any) (int64, error) {
	const maxSeed = 999999999999999
	invalid := errors.New("U30 seed 必须是 0–999999999999999 的整数")
	var seed int64
	switch value := value.(type) {
	case int:
		seed = int64(value)
	case int64:
		seed = value
	case json.Number:
		var err error
		seed, err = value.Int64()
		if err != nil {
			return 0, invalid
		}
	case float64:
		if math.IsNaN(value) || math.IsInf(value, 0) || value != math.Trunc(value) || value < 0 || value > maxSeed {
			return 0, invalid
		}
		seed = int64(value)
	default:
		return 0, invalid
	}
	if seed < 0 || seed > maxSeed {
		return 0, invalid
	}
	return seed, nil
}

// Only workflows whose official media input contract accepts data URLs use
// inline bytes. Other locked workflows retain their existing URL delivery.
func providerSupportsInlineReferences(workflow string) bool {
	switch workflow {
	case "minimax_h3_lightx2v", "minimax_h3_zm_u08", "minimax_h3_zm_u24", "minimax_h3_zm_u30":
		return true
	default:
		return false
	}
}

type providerReference struct {
	field, kind string
	source      store.SourceRefItem
}

func inlineReferenceFields(t *store.ProviderTask) ([]providerReference, error) {
	workflow := providerWorkflowCode(t)
	if !providerSupportsInlineReferences(workflow) {
		return nil, errors.New("工作流尚未验证内联参考素材")
	}
	meta := t.SourceMeta
	if err := store.ValidateReferenceAudioShape(meta); err != nil {
		return nil, err
	}
	if meta.VisualEmpty() && t.SourceRef != "" {
		kind := t.SourceType
		if kind == "" {
			kind = "upload"
		}
		item := store.SourceRefItem{Type: kind, ID: t.SourceRef}
		meta.First = &item
	}
	var fields []providerReference
	if workflow == "minimax_h3_lightx2v" {
		if meta.First == nil {
			return nil, errors.New("首尾帧任务缺少首帧")
		}
		last := meta.Last
		if last == nil {
			last = meta.First
		}
		fields = append(fields, providerReference{"first_frame", "image", *meta.First}, providerReference{"last_frame", "image", *last})
	} else {
		refs := meta.Refs
		if len(refs) == 0 && meta.First != nil {
			refs = []store.SourceRefItem{*meta.First}
		}
		if len(refs) < 1 || len(refs) > 9 {
			return nil, errors.New("多图任务需要 1–9 张参考图")
		}
		for i, item := range refs {
			fields = append(fields, providerReference{fmt.Sprintf("ref_image_%d", i), "image", item})
		}
	}
	if meta.HasReferenceAudio() {
		if workflow == "minimax_h3_lightx2v" {
			return nil, errors.New("首尾帧工作流不支持参考音频")
		}
		for i, audio := range meta.ReferenceAudios() {
			field := fmt.Sprintf("ref_audio_%d", i)
			// Preserve the frozen custom mapping of historical one-file tasks.
			// Canonical ordered audio lists always use the verified 0..2 fields.
			if meta.Audio != nil {
				if configured, ok := t.ParameterMapping["audioField"].(string); ok && configured != "" {
					field = configured
				}
				if workflow == "minimax_h3_zm_u30" && field != "ref_audio_0" {
					return nil, errors.New("U30 参考音频映射必须为 ref_audio_0")
				}
			}
			fields = append(fields, providerReference{field, "audio", audio})
		}
	}
	return fields, nil
}

// Resolve ownership through the existing asset/upload path before reading any
// local or trusted object bytes. The supplier need not reach private storage.
func (r *Runner) attachInlineReferences(ctx context.Context, t *store.ProviderTask, body map[string]any) error {
	fields, err := inlineReferenceFields(t)
	if err != nil {
		return err
	}
	objects := r.objectStore(ctx)
	remaining := store.MaxReferenceMediaBytes
	for _, ref := range fields {
		path, contentType, remote, err := r.Store.ResolveLocalImage(ctx, t.UserID, ref.source)
		if err != nil {
			return err
		}
		dataURL, size, err := inlineProviderReference(ctx, objects, path, contentType, remote, ref.kind, remaining)
		if err != nil {
			return err
		}
		remaining -= size
		body[ref.field] = dataURL
	}
	if t.SourceMeta.HasReferenceAudio() && providerWorkflowCode(t) != "minimax_h3_zm_u30" {
		if field, ok := t.ParameterMapping["audioDurationField"].(string); ok && field != "" {
			body[field] = t.DurationSec
		}
	}
	return nil
}

func inlineProviderReference(ctx context.Context, objects blob.Store, path, contentType, remote, kind string, maxBytes int64) (string, int64, error) {
	if err := ctx.Err(); err != nil {
		return "", 0, err
	}
	if maxBytes <= 0 {
		return "", 0, errors.New("参考媒体合计超过 50MiB")
	}
	contentType, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return "", 0, errors.New("参考素材 MIME 类型无效")
	}
	if contentType == "audio/x-wav" || contentType == "audio/wave" {
		contentType = "audio/wav"
	}
	validImage := kind == "image" && (contentType == "image/png" || contentType == "image/jpeg" || contentType == "image/webp")
	validAudio := kind == "audio" && (contentType == "audio/mpeg" || contentType == "audio/wav" || contentType == "audio/flac")
	if !validImage && !validAudio {
		return "", 0, errors.New("不支持该参考素材类型")
	}
	var reader io.ReadCloser
	if path != "" {
		reader, err = os.Open(path)
		if err != nil {
			return "", 0, errors.New("本地参考素材读取失败")
		}
	} else {
		if objects == nil || !objects.Configured() || remote == "" {
			return "", 0, errors.New("参考素材不可用")
		}
		// RefreshGetURL also checks that the URL belongs to the configured
		// bucket. Never fetch an arbitrary URL supplied through asset metadata.
		url, err := objects.RefreshGetURL(ctx, remote, 5*time.Minute)
		if err != nil {
			return "", 0, errors.New("参考素材对象地址不可用")
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return "", 0, errors.New("参考素材对象地址无效")
		}
		client := &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}}
		res, err := client.Do(req)
		if err != nil {
			// Do not retain signed query strings from transport errors.
			return "", 0, errors.New("参考素材对象读取失败")
		}
		if res.StatusCode != http.StatusOK {
			res.Body.Close()
			return "", 0, fmt.Errorf("参考素材对象读取状态 %d", res.StatusCode)
		}
		reader = res.Body
	}
	defer reader.Close()
	data, err := io.ReadAll(io.LimitReader(reader, maxBytes+1))
	if err != nil {
		return "", 0, errors.New("参考素材读取失败")
	}
	if int64(len(data)) > maxBytes {
		return "", 0, errors.New("参考媒体合计超过 50MiB")
	}
	if len(data) == 0 {
		return "", 0, errors.New("参考素材为空")
	}
	if validImage && http.DetectContentType(data) != contentType {
		return "", 0, errors.New("图片内容与 MIME 类型不一致")
	}
	return "data:" + contentType + ";base64," + base64.StdEncoding.EncodeToString(data), int64(len(data)), nil
}

func (r *Runner) attachReferenceAudio(ctx context.Context, t *store.ProviderTask, body map[string]any) error {
	if len(t.SourceMeta.Audios) > 0 {
		return errors.New("当前工作流不支持多参考音频")
	}
	if t.SourceMeta.Audio == nil {
		return nil
	}
	storeClient := r.objectStore(ctx)
	if !storeClient.Configured() {
		return fmt.Errorf("对象存储尚未配置，无法提交参考音频")
	}
	if err := storeClient.EnsureBucket(ctx); err != nil {
		return err
	}
	path, mime, remote, err := r.Store.ResolveLocalImage(ctx, t.UserID, *t.SourceMeta.Audio)
	if err != nil {
		return err
	}
	var url string
	if remote != "" && (path == "" || strings.HasPrefix(remote, "http")) {
		url = remote
	} else {
		if path == "" {
			return fmt.Errorf("参考音频文件不可用")
		}
		key := fmt.Sprintf("sources/%s/%s/reference_audio%s", time.Now().UTC().Format("20060102"), t.PublicID, extOf(path, mime))
		url, err = storeClient.PutFile(ctx, key, path, mime)
		if err != nil {
			return err
		}
	}
	field := "ref_audio_0"
	if configured, ok := t.ParameterMapping["audioField"].(string); ok && configured != "" {
		field = configured
	}
	body[field] = url
	if configured, ok := t.ParameterMapping["audioDurationField"].(string); ok && configured != "" {
		body[configured] = t.DurationSec
	}
	return nil
}

func isTextCreation(code string) bool {
	return code == "text_to_video" || code == "wf-h3-text"
}

func isMultiImageCreation(code string) bool {
	return code == "multi_image_to_video" || code == "wf-h3-multi"
}

func (r *Runner) attachImageURLs(ctx context.Context, storeClient blob.Store, t *store.ProviderTask, body map[string]any) error {
	meta := t.SourceMeta
	if meta.Empty() && t.SourceRef != "" {
		item := store.SourceRefItem{Type: t.SourceType, ID: t.SourceRef}
		if item.Type == "" {
			item.Type = "upload"
		}
		if isMultiImageCreation(t.ClientWorkflow) {
			meta.Refs = []store.SourceRefItem{item}
		} else {
			meta.First = &item
		}
	}

	uploadSlot := func(slot string, item store.SourceRefItem) (string, error) {
		path, mime, remote, err := r.Store.ResolveLocalImage(ctx, t.UserID, item)
		if err != nil {
			return "", err
		}
		if remote != "" && (path == "" || strings.HasPrefix(remote, "http")) {
			// Already a remote URL — optionally mirror to COS for durability.
			if strings.HasPrefix(remote, "http://") || strings.HasPrefix(remote, "https://") {
				key := fmt.Sprintf("sources/%s/%s/%s%s", time.Now().UTC().Format("20060102"), t.PublicID, slot, extOf(remote, mime))
				mirrored, err := storeClient.PullURL(ctx, remote, key, mime)
				if err == nil && mirrored != "" {
					return mirrored, nil
				}
				return remote, nil
			}
		}
		if path == "" {
			return "", fmt.Errorf("素材文件不可用: %s", slot)
		}
		key := fmt.Sprintf("sources/%s/%s/%s%s", time.Now().UTC().Format("20060102"), t.PublicID, slot, extOf(path, mime))
		return storeClient.PutFile(ctx, key, path, mime)
	}

	switch {
	case isMultiImageCreation(t.ClientWorkflow):
		refs := meta.Refs
		if len(refs) == 0 && meta.First != nil {
			refs = []store.SourceRefItem{*meta.First}
		}
		if len(refs) == 0 {
			return fmt.Errorf("多图任务缺少参考图")
		}
		for i, ref := range refs {
			if i > 8 {
				break
			}
			url, err := uploadSlot(fmt.Sprintf("ref_%d", i), ref)
			if err != nil {
				return err
			}
			body[fmt.Sprintf("ref_image_%d", i)] = url
		}
	default: // wf-h3-image keyframes
		if meta.First == nil {
			return fmt.Errorf("首尾帧任务缺少首帧")
		}
		firstURL, err := uploadSlot("first", *meta.First)
		if err != nil {
			return err
		}
		body["first_frame"] = firstURL
		lastItem := meta.Last
		if lastItem == nil {
			lastItem = meta.First
		}
		lastURL, err := uploadSlot("last", *lastItem)
		if err != nil {
			return err
		}
		body["last_frame"] = lastURL
	}
	return nil
}

func extOf(path, mime string) string {
	ext := strings.ToLower(filepath.Ext(path))
	if ext == ".jpg" || ext == ".jpeg" || ext == ".png" || ext == ".webp" || ext == ".gif" || ext == ".mp3" || ext == ".wav" || ext == ".flac" || ext == ".m4a" || ext == ".mp4" {
		return ext
	}
	switch mime {
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "audio/mpeg":
		return ".mp3"
	case "audio/wav", "audio/x-wav":
		return ".wav"
	case "audio/flac":
		return ".flac"
	case "audio/mp4", "video/mp4":
		return ".m4a"
	default:
		return ".jpg"
	}
}

func (r *Runner) poll(ctx context.Context, t *store.ProviderTask) error {
	if t.UpstreamStatus == "WAITING_STORAGE" && t.ResultURL != "" {
		return r.persistResult(ctx, t, t.ResultURL, 0)
	}
	adapter, err := r.resolveAdapter(t.AdapterCode, true)
	if err != nil {
		return err
	}
	creds, err := r.resolveSupplierCredentials(ctx, t.SupplierCode)
	if err != nil {
		return r.Store.MarkTaskWaitingForConfigurationWithToken(ctx, t.ID, "锁定供应商凭据尚未配置", t.ClaimToken)
	}
	started := time.Now()
	res, err := adapter.Query(ctx, creds, t.ExecutionType, t.UpstreamTaskID)
	if err != nil {
		return err
	}
	_ = r.Store.RecordProviderEvent(ctx, t.ID, "polled", t.ExecutionType, t.UpstreamTaskID, res.Status, nil, time.Since(started).Milliseconds())
	status := strings.ToUpper(res.Status)
	switch status {
	case "SUCCESS", "COMPLETED", "DONE":
		url := t.ResultURL
		for _, item := range res.Results {
			if item.URL != "" {
				url = item.URL
				break
			}
		}
		return r.persistResult(ctx, t, url, res.Duration)
	case "FAILED", "ERROR", "CANCELLED", "CANCELED":
		return r.Store.FailTaskUpstreamWithToken(ctx, t.ID, "upstream "+status, t.ClaimToken)
	case "QUEUED", "PENDING":
		return r.Store.UpdateTaskUpstreamWithRetryAndToken(ctx, t.ID, res.Status, 12, 12*time.Second, t.ClaimToken)
	case "RUNNING", "PROCESSING":
		prog := t.Progress
		if prog < 20 {
			prog = 20
		} else if prog < 90 {
			prog += 8
		}
		return r.Store.UpdateTaskUpstreamWithRetryAndToken(ctx, t.ID, res.Status, prog, 12*time.Second, t.ClaimToken)
	default:
		return r.Store.UpdateTaskUpstreamWithRetryAndToken(ctx, t.ID, res.Status, t.Progress, 12*time.Second, t.ClaimToken)
	}
}

func (r *Runner) persistResult(ctx context.Context, t *store.ProviderTask, resultURL string, upstreamDuration int) error {
	if resultURL == "" {
		return fmt.Errorf("upstream success without result URL")
	}
	// PullURL can download a large video. Keep it below the two-minute poll
	// lease so a second worker can safely retry after a crash; completion is
	// fenced by the claim token below.
	deliveryCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	storeClient := r.objectStore(deliveryCtx)
	if !storeClient.Configured() {
		return r.Store.MarkTaskDeliveryPendingWithToken(ctx, t.ID, resultURL, "对象存储尚未配置，无法完成持久化交付", t.ClaimToken)
	}
	if err := storeClient.EnsureBucket(deliveryCtx); err != nil {
		return r.Store.MarkTaskDeliveryPendingWithToken(ctx, t.ID, resultURL, fmt.Sprintf("对象存储桶不可用: %v", err), t.ClaimToken)
	}
	key := fmt.Sprintf("results/%s/%s.mp4", time.Now().UTC().Format("20060102"), t.PublicID)
	ossURL, err := storeClient.PullURL(deliveryCtx, resultURL, key, "video/mp4")
	if err != nil {
		return r.Store.MarkTaskDeliveryPendingWithToken(ctx, t.ID, resultURL, fmt.Sprintf("对象存储交付失败: %v", err), t.ClaimToken)
	}
	log.Printf("task %s persisted to %s object %s", t.PublicID, storeClient.Provider(), key)
	return r.Store.CompleteTaskUpstreamWithToken(ctx, t.ID, resultURL, ossURL, upstreamDuration, t.ClaimToken)
}
