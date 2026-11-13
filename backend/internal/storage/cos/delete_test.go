package cos

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/sbu2video/backend/internal/storage/blob"
	cossdk "github.com/tencentyun/cos-go-sdk-v5"
)

func deletionClient(transport testTransport) *Client {
	c := New(Config{SecretID: "test-access", SecretKey: "test-secret", Bucket: "media-123456", Region: "ap-test", UseIntranet: true})
	base, _ := url.Parse("https://media-123456.cos-internal.ap-test.myqcloud.com")
	c.cli = cossdk.NewClient(&cossdk.BaseURL{BucketURL: base}, &http.Client{Transport: transport})
	return c
}

func TestDeleteURLUsesOnlyConfiguredBucketAndDiscardsStoredQuery(t *testing.T) {
	for _, status := range []int{http.StatusNoContent, http.StatusNotFound} {
		calls := 0
		key := "results/海 岸+100%#?.mp4"
		c := deletionClient(func(r *http.Request) (*http.Response, error) {
			calls++
			if r.Method != http.MethodDelete || r.URL.Host != "media-123456.cos-internal.ap-test.myqcloud.com" || r.URL.Path != "/"+key || r.URL.RawQuery != "" {
				t.Fatal("deletion must use only the SDK's configured bucket and trusted object key")
			}
			return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`<Error><Code>NoSuchKey</Code></Error>`)), Request: r}, nil
		})
		for _, base := range []string{c.PublicBaseURL(), "https://media-123456.cos-internal.ap-test.myqcloud.com"} {
			u, _ := url.Parse(base)
			u.Path += "/" + key
			u.RawQuery = "q-signature=expired&versionId=another-version&response-content-disposition=inline"
			if err := c.DeleteURL(context.Background(), u.String()); err != nil {
				t.Fatalf("trusted deletion status %d returned %v", status, err)
			}
		}
		if calls != 2 {
			t.Fatalf("expected one deletion per trusted URL, got %d", calls)
		}
	}
}

func TestDeleteURLRejectsForeignOrMalformedURLsWithoutRequests(t *testing.T) {
	calls := 0
	c := deletionClient(func(r *http.Request) (*http.Response, error) { calls++; return nil, errors.New("unexpected request") })
	for _, stored := range []string{
		"https://other-123456.cos.ap-test.myqcloud.com/result.mp4",
		"https://media-123456.cos.ap-other.myqcloud.com/result.mp4",
		"https://media-123456.cos.ap-test.myqcloud.com.evil.test/result.mp4",
		"https://media-123456.cos.ap-test.myqcloud.com/../result.mp4",
		"https://media-123456.cos.ap-test.myqcloud.com/%2e%2e/result.mp4",
		"https://media-123456.cos.ap-test.myqcloud.com/first%2fresult.mp4",
		"https://media-123456.cos.ap-test.myqcloud.com/%252e%252e/result.mp4",
		"https://user:password@media-123456.cos.ap-test.myqcloud.com/result.mp4",
		"https://media-123456.cos.ap-test.myqcloud.com/",
		"http://media-123456.cos.ap-test.myqcloud.com/result.mp4",
		"/result.mp4",
	} {
		if err := c.DeleteURL(context.Background(), stored); !errors.Is(err, blob.ErrUntrustedObjectURL) {
			t.Fatal("untrusted deletion must return the sanitized URL-boundary error")
		}
	}
	if calls != 0 {
		t.Fatal("untrusted deletion issued an HTTP request")
	}
	// An internal URL is not trusted unless this configuration enables it.
	c.Cfg.UseIntranet = false
	if err := c.DeleteURL(context.Background(), "https://media-123456.cos-internal.ap-test.myqcloud.com/result.mp4"); !errors.Is(err, blob.ErrUntrustedObjectURL) || calls != 0 {
		t.Fatal("disabled internal bucket base must not be accepted")
	}
}

func TestDeleteURLPreservesFailuresAndCancellation(t *testing.T) {
	calls := 0
	c := deletionClient(func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: http.StatusForbidden, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`<Error><Code>AccessDenied</Code></Error>`)), Request: r}, nil
	})
	if err := c.DeleteURL(context.Background(), c.ObjectURL("results/test.mp4")); err == nil || cossdk.IsNotFoundError(err) {
		t.Fatal("permission failures must remain errors for cleanup retry")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := c.DeleteURL(ctx, c.ObjectURL("results/test.mp4")); !errors.Is(err, context.Canceled) || calls != 1 {
		t.Fatal("canceled deletion must not issue a request")
	}
	if err := New(Config{}).DeleteURL(context.Background(), c.ObjectURL("results/test.mp4")); err == nil {
		t.Fatal("unconfigured storage must not acknowledge deletion")
	}
}
