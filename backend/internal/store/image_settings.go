package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/sbu2video/backend/internal/crypto"
)

var ErrImageConflict = errors.New("图片配置或价格已更新，请重新预估后确认")
var ErrImageUnavailable = errors.New("图片创作暂不可用，请联系管理员检查模型、售价和存储配置")
var ErrImageRequestConflict = errors.New("此请求编号已用于其他创作，请恢复原任务后再试")
var ErrImageInsufficientBalance = errors.New("余额不足，请前往钱包补充余额")
var ErrInvalidImageRequest = errors.New("图片请求参数无效")

func invalidImageRequest(message string) error {
	return fmt.Errorf("%w：%s", ErrInvalidImageRequest, message)
}

var imageModelID = regexp.MustCompile(`^[A-Za-z0-9_.:/-]{1,128}$`)
var imageSize = regexp.MustCompile(`^[1-9][0-9]{2,3}x[1-9][0-9]{2,3}$`)

type ImagePrice struct {
	Size          string  `json:"size"`
	Quality       string  `json:"quality"`
	PricePerImage float64 `json:"pricePerImage"`
}
type ImageModel struct {
	ID                string       `json:"id"`
	Name              string       `json:"name"`
	Enabled           bool         `json:"enabled"`
	Sizes             []string     `json:"sizes"`
	Qualities         []string     `json:"qualities"`
	SupportsReference bool         `json:"supportsReference"`
	Prices            []ImagePrice `json:"prices"`
}
type ImageSettings struct {
	Revision         int64        `json:"revision"`
	Enabled          bool         `json:"enabled"`
	BaseURL          string       `json:"baseUrl"`
	APIKeyConfigured bool         `json:"apiKeyConfigured"`
	APIKey           string       `json:"apiKey,omitempty"`
	Models           []ImageModel `json:"models"`
}

func DefaultImageSettings() ImageSettings {
	out := ImageSettings{Models: []ImageModel{}}
	for _, id := range []string{"gpt-image-2", "gpt-image-2.5-flare", "gpt-image-2.5-sunburst", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst"} {
		out.Models = append(out.Models, ImageModel{ID: id, Name: id, Sizes: []string{"1024x1024", "1536x1024", "1024x1536"}, Qualities: []string{"low", "medium", "high"}, Prices: []ImagePrice{}})
	}
	return out
}
func ValidateImageSettings(in *ImageSettings) error {
	in.BaseURL = strings.TrimRight(strings.TrimSpace(in.BaseURL), "/")
	if in.BaseURL != "" {
		u, err := url.Parse(in.BaseURL)
		if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost" || u.Hostname() == "::1"))) {
			return errors.New("图片接口需使用有效HTTPS地址，不可包含凭据或查询参数")
		}
	}
	if in.Enabled && in.BaseURL == "" {
		return errors.New("启用图片创作前请填写接口地址")
	}
	if len(in.APIKey) > 4096 || strings.ContainsAny(in.APIKey, "\r\n") {
		return errors.New("图片接口密钥格式不正确")
	}
	if len(in.Models) > 30 {
		return errors.New("最多配置30个图片模型")
	}
	seen := map[string]bool{}
	for i := range in.Models {
		m := &in.Models[i]
		m.ID = strings.TrimSpace(m.ID)
		m.Name = strings.TrimSpace(m.Name)
		if !imageModelID.MatchString(m.ID) || seen[m.ID] || len([]rune(m.Name)) < 1 || len([]rune(m.Name)) > 64 {
			return errors.New("图片模型编号或名称不正确")
		}
		seen[m.ID] = true
		if len(m.Sizes) == 0 || len(m.Sizes) > 12 || len(m.Qualities) == 0 || len(m.Qualities) > 8 || len(m.Prices) > 96 {
			return errors.New("图片模型参数数量不正确")
		}
		for _, s := range m.Sizes {
			if !imageSize.MatchString(s) {
				return errors.New("图片尺寸须使用1024x1024等像素格式")
			}
		}
		for _, q := range m.Qualities {
			if !slices.Contains([]string{"low", "medium", "high", "auto", "xhigh", "max"}, q) {
				return errors.New("图片质量参数不正确")
			}
		}
		prices := map[string]bool{}
		for _, p := range m.Prices {
			k := p.Size + ":" + p.Quality
			if !slices.Contains(m.Sizes, p.Size) || !slices.Contains(m.Qualities, p.Quality) || prices[k] || math.IsNaN(p.PricePerImage) || math.IsInf(p.PricePerImage, 0) || p.PricePerImage < 0.01 || p.PricePerImage > 1000000 || math.Abs(p.PricePerImage*100-math.Round(p.PricePerImage*100)) > 0.00001 {
				return errors.New("售价须按尺寸和质量唯一配置，金额大于0并精确到分")
			}
			prices[k] = true
		}
		if m.Enabled && len(m.Prices) == 0 {
			return errors.New("启用模型前至少配置一个有效售价")
		}
	}
	return nil
}
func (s *Store) GetImageSettings(ctx context.Context) (ImageSettings, error) {
	out := DefaultImageSettings()
	values, err := s.GetSettings(ctx, []string{"image_api_config", "image_api_key"})
	if err != nil {
		return out, err
	}
	if values["image_api_config"] != "" {
		if err = json.Unmarshal([]byte(values["image_api_config"]), &out); err != nil {
			return out, err
		}
	}
	out.APIKey = ""
	out.APIKeyConfigured = values["image_api_key"] != ""
	return out, nil
}
func (s *Store) SaveImageSettings(ctx context.Context, secretKey string, in ImageSettings) (ImageSettings, error) {
	if err := ValidateImageSettings(&in); err != nil {
		return ImageSettings{}, invalidImageRequest(err.Error())
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return ImageSettings{}, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('sub2video:image-settings'))`); err != nil {
		return ImageSettings{}, err
	}
	var raw string
	var current ImageSettings
	err = tx.QueryRow(ctx, `SELECT value FROM settings WHERE key='image_api_config' FOR UPDATE`).Scan(&raw)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return ImageSettings{}, err
	}
	if raw != "" {
		if err = json.Unmarshal([]byte(raw), &current); err != nil {
			return ImageSettings{}, err
		}
	}
	if in.Revision != current.Revision {
		return ImageSettings{}, ErrImageConflict
	}
	if current.BaseURL != "" && current.BaseURL != in.BaseURL && strings.TrimSpace(in.APIKey) == "" {
		return ImageSettings{}, invalidImageRequest("修改图片接口地址时请重新填写对应密钥")
	}
	if in.APIKey != "" {
		enc, e := crypto.EncryptAESGCM(secretKey, in.APIKey)
		if e != nil {
			return ImageSettings{}, errors.New("无法保存图片接口凭据")
		}
		if _, err = tx.Exec(ctx, `INSERT INTO settings(key,value) VALUES('image_api_key',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()`, enc); err != nil {
			return ImageSettings{}, err
		}
	}
	in.APIKey = ""
	in.APIKeyConfigured = false
	in.Revision = current.Revision + 1
	encoded, _ := json.Marshal(in)
	if _, err = tx.Exec(ctx, `INSERT INTO settings(key,value) VALUES('image_api_config',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()`, string(encoded)); err != nil {
		return ImageSettings{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return ImageSettings{}, err
	}
	return s.GetImageSettings(ctx)
}
func (s *Store) ImageProviderSecret(ctx context.Context, secretKey string) (string, error) {
	encrypted, err := s.GetSetting(ctx, "image_api_key")
	if err != nil {
		return "", err
	}
	if encrypted == "" {
		return "", ErrImageUnavailable
	}
	plain, err := crypto.DecryptAESGCM(secretKey, encrypted)
	if err != nil || plain == "" {
		return "", ErrImageUnavailable
	}
	return plain, nil
}
func (s *Store) LoadImageProvider(ctx context.Context, secretKey string) (ImageSettings, string, error) {
	values, err := s.GetSettings(ctx, []string{"image_api_config", "image_api_key"})
	if err != nil {
		return ImageSettings{}, "", err
	}
	var cfg ImageSettings
	if json.Unmarshal([]byte(values["image_api_config"]), &cfg) != nil || !cfg.Enabled || values["image_api_key"] == "" {
		return cfg, "", ErrImageUnavailable
	}
	key, err := crypto.DecryptAESGCM(secretKey, values["image_api_key"])
	if err != nil || key == "" {
		return cfg, "", ErrImageUnavailable
	}
	return cfg, key, nil
}

type ImageParams struct {
	ModelID    string     `json:"modelId"`
	ModelCode  string     `json:"modelCode,omitempty"`
	Size       string     `json:"size"`
	Quality    string     `json:"quality"`
	Count      int        `json:"count"`
	N          int        `json:"n,omitempty"`
	SourceMeta SourceMeta `json:"sourceMeta"`
}
type ImageTaskInput struct {
	ImageParams
	Title           string                              `json:"title"`
	Prompt          string                              `json:"prompt"`
	ProjectID       string                              `json:"projectId"`
	CanvasContext   *CanvasContext                      `json:"canvasContext,omitempty"`
	ClientRequestID string                              `json:"clientRequestId"`
	PricingRevision string                              `json:"pricingRevision"`
	Preflight       func(context.Context, *Store) error `json:"-"`
}

func ValidateImageParams(in *ImageParams) error {
	if in.Count == 0 {
		in.Count = 1
	}
	if in.N != 0 && in.N != 1 {
		return errors.New("首版每次生成1张图片")
	}
	in.N = 1
	if in.Count != 1 || !imageModelID.MatchString(in.ModelID) || !imageSize.MatchString(in.Size) || in.Quality == "" {
		return errors.New("图片模型、尺寸、质量或数量不正确")
	}
	if in.SourceMeta.First != nil || in.SourceMeta.Last != nil || len(in.SourceMeta.Extras) > 0 || in.SourceMeta.HasReferenceAudio() || len(in.SourceMeta.Refs) > 4 {
		return errors.New("图片参考只支持最多4张已有图片，不支持音频")
	}
	seen := map[string]bool{}
	for _, ref := range in.SourceMeta.Refs {
		if (ref.Type != "asset" && ref.Type != "upload") || !directorIDPattern.MatchString(ref.ID) || seen[ref.Type+":"+ref.ID] {
			return errors.New("图片参考格式不正确或重复")
		}
		seen[ref.Type+":"+ref.ID] = true
	}
	return nil
}
func (s *Store) ResolveImagePrice(ctx context.Context, userID int64, in *ImageParams) (ImageModel, float64, string, error) {
	if err := ValidateImageParams(in); err != nil {
		return ImageModel{}, 0, "", invalidImageRequest(err.Error())
	}
	cfg, err := s.GetImageSettings(ctx)
	if err != nil {
		return ImageModel{}, 0, "", err
	}
	if !cfg.Enabled || !cfg.APIKeyConfigured || cfg.BaseURL == "" {
		return ImageModel{}, 0, "", ErrImageUnavailable
	}
	for _, m := range cfg.Models {
		if m.ID != in.ModelID || !m.Enabled {
			continue
		}
		if len(in.SourceMeta.Refs) > 0 && !m.SupportsReference {
			return ImageModel{}, 0, "", invalidImageRequest("当前模型未开放参考图编辑")
		}
		for _, ref := range in.SourceMeta.Refs {
			if err = s.validateImageReference(ctx, userID, ref); err != nil {
				return ImageModel{}, 0, "", err
			}
		}
		for _, p := range m.Prices {
			if p.Size == in.Size && p.Quality == in.Quality && p.PricePerImage > 0 {
				in.ModelCode = m.ID
				return m, p.PricePerImage, strconv.FormatInt(cfg.Revision, 10), nil
			}
		}
	}
	return ImageModel{}, 0, "", fmt.Errorf("%w：该模型参数尚未配置售价", ErrImageUnavailable)
}

func (s *Store) validateImageReference(ctx context.Context, userID int64, ref SourceRefItem) error {
	switch ref.Type {
	case "upload":
		up, err := s.GetUpload(ctx, userID, ref.ID)
		if errors.Is(err, ErrNotFound) {
			return invalidImageRequest("上传素材不存在或无权访问")
		}
		if err != nil {
			return err
		}
		if !slices.Contains([]string{"image/png", "image/jpeg", "image/webp", "image/gif"}, strings.ToLower(strings.TrimSpace(up.MimeType))) {
			return invalidImageRequest("请选择图片素材")
		}
	case "asset":
		item, _, err := s.FindUserAsset(ctx, userID, ref.ID)
		if errors.Is(err, ErrNotFound) {
			return invalidImageRequest("资产素材不存在或无权访问")
		}
		if err != nil {
			return err
		}
		if item.Type != "image" {
			return invalidImageRequest("请选择图片资产")
		}
	default:
		return invalidImageRequest("图片参考来源不正确")
	}
	return nil
}
