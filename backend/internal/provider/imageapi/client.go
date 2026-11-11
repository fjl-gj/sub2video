package imageapi

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"mime/multipart"
	"net"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
	"time"
)

const MaxImageBytes = 32 << 20

type Source struct {
	Data     []byte
	MimeType string
}
type Request struct {
	Model, Prompt, Size, Quality string
	References                   []Source
}
type Result struct {
	Data          []byte
	MimeType      string
	Width, Height int
	Usage         json.RawMessage
	RequestID     string
}
type CallError struct {
	Uncertain bool
	RequestID string
	Status    int
}

func (e *CallError) Error() string {
	if e.Status != 0 {
		return fmt.Sprintf("图片接口返回状态 %d", e.Status)
	}
	return "图片接口提交结果未能确认"
}

type Client struct {
	BaseURL, Token string
	HTTP           *http.Client
}

func New(base, token string) *Client {
	return &Client{BaseURL: strings.TrimRight(base, "/"), Token: token, HTTP: &http.Client{Timeout: 5 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}
func (c *Client) Generate(ctx context.Context, in Request) (*Result, error) {
	if len(in.References) > 4 || strings.TrimSpace(in.Model) == "" || strings.TrimSpace(in.Prompt) == "" {
		return nil, errors.New("图片生成参数不完整")
	}
	var body io.Reader
	var contentType, path string
	if len(in.References) == 0 {
		raw, err := json.Marshal(map[string]any{"model": in.Model, "prompt": in.Prompt, "size": in.Size, "quality": in.Quality, "n": 1, "output_format": "png"})
		if err != nil {
			return nil, err
		}
		body = bytes.NewReader(raw)
		contentType = "application/json"
		path = "/images/generations"
	} else {
		b := &bytes.Buffer{}
		w := multipart.NewWriter(b)
		for k, v := range map[string]string{"model": in.Model, "prompt": in.Prompt, "size": in.Size, "quality": in.Quality, "n": "1", "output_format": "png"} {
			if err := w.WriteField(k, v); err != nil {
				return nil, err
			}
		}
		for i, source := range in.References {
			if len(source.Data) == 0 || len(source.Data) > MaxImageBytes {
				return nil, errors.New("参考图片过大或为空")
			}
			suffix := ".png"
			if source.MimeType == "image/jpeg" {
				suffix = ".jpg"
			}
			if source.MimeType == "image/webp" {
				suffix = ".webp"
			}
			header := make(textproto.MIMEHeader)
			header.Set("Content-Disposition", mime.FormatMediaType("form-data", map[string]string{"name": "image[]", "filename": fmt.Sprintf("reference-%d%s", i+1, suffix)}))
			header.Set("Content-Type", source.MimeType)
			part, err := w.CreatePart(header)
			if err != nil {
				return nil, err
			}
			if _, err = part.Write(source.Data); err != nil {
				return nil, err
			}
		}
		if err := w.Close(); err != nil {
			return nil, err
		}
		body = b
		contentType = w.FormDataContentType()
		path = "/images/edits"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+path, body)
	if err != nil {
		return nil, errors.New("图片接口地址不正确")
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Accept", "application/json")
	client := c.HTTP
	if client == nil {
		client = New(c.BaseURL, c.Token).HTTP
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, &CallError{Uncertain: true}
	}
	defer res.Body.Close()
	requestID := safeRequestID(res.Header.Get("x-request-id"))
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, &CallError{Status: res.StatusCode, RequestID: requestID, Uncertain: res.StatusCode >= 500 || res.StatusCode == 408 || res.StatusCode == 409}
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 64<<20+1))
	if err != nil || len(raw) > 64<<20 {
		return nil, &CallError{Uncertain: true, RequestID: requestID}
	}
	var payload struct {
		Data []struct {
			Base64 string `json:"b64_json"`
			URL    string `json:"url"`
		} `json:"data"`
		Usage        json.RawMessage `json:"usage"`
		GenerationID string          `json:"generation_id"`
	}
	if json.Unmarshal(raw, &payload) != nil || len(payload.Data) != 1 {
		return nil, &CallError{Uncertain: true, RequestID: requestID}
	}
	if requestID == "" {
		requestID = safeRequestID(payload.GenerationID)
	}
	var data []byte
	if payload.Data[0].Base64 != "" {
		data, err = base64.StdEncoding.DecodeString(payload.Data[0].Base64)
	} else if payload.Data[0].URL != "" {
		data, err = c.FetchImage(ctx, payload.Data[0].URL)
	} else {
		err = errors.New("missing image")
	}
	if err != nil {
		return nil, &CallError{Uncertain: true, RequestID: requestID}
	}
	mime, width, height, err := ValidateImage(data)
	if err != nil {
		return nil, &CallError{Uncertain: true, RequestID: requestID}
	}
	return &Result{Data: data, MimeType: mime, Width: width, Height: height, Usage: safeUsage(payload.Usage), RequestID: requestID}, nil
}
func ValidateImage(data []byte) (string, int, int, error) {
	if len(data) == 0 || len(data) > MaxImageBytes {
		return "", 0, 0, errors.New("图片内容为空或超过32MB")
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return "", 0, 0, errors.New("图片格式无法识别")
	}
	if cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 8192 || cfg.Height > 8192 || int64(cfg.Width)*int64(cfg.Height) > 40000000 {
		return "", 0, 0, errors.New("图片尺寸超出限制")
	}
	decoded, decodedFormat, err := image.Decode(bytes.NewReader(data))
	if err != nil || decodedFormat != format || decoded.Bounds().Dx() != cfg.Width || decoded.Bounds().Dy() != cfg.Height {
		return "", 0, 0, errors.New("图片内容无法完整解码")
	}
	switch format {
	case "png":
		return "image/png", cfg.Width, cfg.Height, nil
	case "jpeg":
		return "image/jpeg", cfg.Width, cfg.Height, nil
	case "gif":
		return "image/gif", cfg.Width, cfg.Height, nil
	}
	return "", 0, 0, errors.New("图片格式暂不支持")
}

// Older project assets may have no MIME metadata. Identify references from
// their actual bytes; file names and saved metadata never select multipart MIME.
func ReferenceMIME(data []byte) (string, error) {
	if len(data) == 0 || len(data) > MaxImageBytes {
		return "", errors.New("参考图片为空或过大")
	}
	mime := http.DetectContentType(data)
	switch mime {
	case "image/png", "image/jpeg", "image/gif":
		actual, _, _, err := ValidateImage(data)
		return actual, err
	case "image/webp":
		if len(data) < 20 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
			return "", errors.New("参考图片格式不正确")
		}
		return mime, nil
	default:
		return "", errors.New("参考素材不是支持的图片")
	}
}
func safeRequestID(s string) string {
	if len(s) > 128 {
		return ""
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' || r == '.') {
			return ""
		}
	}
	return s
}
func safeUsage(raw json.RawMessage) json.RawMessage {
	var in map[string]any
	if json.Unmarshal(raw, &in) != nil {
		return json.RawMessage(`{}`)
	}
	out := map[string]any{}
	for _, k := range []string{"total_tokens", "input_tokens", "output_tokens"} {
		if n, ok := in[k].(float64); ok && n >= 0 && n < 1e12 {
			out[k] = n
		}
	}
	if details, ok := in["input_tokens_details"].(map[string]any); ok {
		safe := map[string]any{}
		for _, k := range []string{"text_tokens", "image_tokens", "cached_tokens"} {
			if n, ok := details[k].(float64); ok && n >= 0 && n < 1e12 {
				safe[k] = n
			}
		}
		out["input_tokens_details"] = safe
	}
	b, _ := json.Marshal(out)
	return b
}

// FetchImage never forwards the provider credential to an image URL. References
// are fetched separately by the worker from its own ownership-checked storage.
func (c *Client) FetchImage(ctx context.Context, rawURL string) ([]byte, error) {
	u, err := url.Parse(rawURL)
	if err != nil || u.User != nil || u.Host == "" {
		return nil, errors.New("图片下载地址不正确")
	}
	base, _ := url.Parse(c.BaseURL)
	testLocal := base != nil && (base.Hostname() == "127.0.0.1" || base.Hostname() == "localhost") && u.Hostname() == base.Hostname()
	if !testLocal {
		if u.Scheme != "https" {
			return nil, errors.New("图片下载必须使用HTTPS")
		}
		ips, e := net.DefaultResolver.LookupIPAddr(ctx, u.Hostname())
		if e != nil {
			return nil, errors.New("图片下载域名不可用")
		}
		for _, ip := range ips {
			if ip.IP.IsLoopback() || ip.IP.IsPrivate() || ip.IP.IsLinkLocalUnicast() || ip.IP.IsUnspecified() {
				return nil, errors.New("图片下载地址不可用")
			}
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, errors.New("图片下载地址不正确")
	}
	httpClient := &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := httpClient.Do(req)
	if err != nil {
		return nil, errors.New("图片下载失败")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, errors.New("图片下载失败")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, MaxImageBytes+1))
	if err != nil || len(data) > MaxImageBytes {
		return nil, errors.New("图片下载超出限制")
	}
	return data, nil
}
