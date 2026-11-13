package minio

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	minioclient "github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"github.com/sbu2video/backend/internal/storage/blob"
)

func deletionClient(t *testing.T, transport testTransport) *Client {
	t.Helper()
	c := testClient(t)
	var err error
	c.cli, err = minioclient.New(c.Cfg.Endpoint, &minioclient.Options{
		Secure: true, Region: "us-east-1", Creds: credentials.NewStaticV4("test-access", "test-secret", ""), Transport: transport,
	})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestDeleteURLUsesOnlyConfiguredBucketAndDiscardsStoredQuery(t *testing.T) {
	for _, status := range []int{http.StatusNoContent, http.StatusNotFound} {
		calls := 0
		key := "results/海 岸+100%#?.mp4"
		c := deletionClient(t, func(r *http.Request) (*http.Response, error) {
			calls++
			if r.Method != http.MethodDelete || r.URL.Host != "storage.example.test:9000" || r.URL.Path != "/media/"+key || r.URL.RawQuery != "" {
				t.Fatal("deletion must use only the SDK's configured bucket and trusted object key")
			}
			return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`<Error><Code>NoSuchKey</Code></Error>`)), Request: r}, nil
		})
		for _, base := range []string{"https://storage.example.test:9000/media", c.Cfg.PublicBase} {
			u, _ := url.Parse(base)
			u.Path += "/" + key
			u.RawQuery = "X-Amz-Signature=expired&versionId=another-version&response-content-disposition=inline"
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
	c := deletionClient(t, func(r *http.Request) (*http.Response, error) { calls++; return nil, errors.New("unexpected request") })
	for _, stored := range []string{
		"https://other.test/media/result.mp4",
		"https://storage.example.test:9000/other/result.mp4",
		"https://storage.example.test:9000/media-other/result.mp4",
		"https://cdn.example.test/content/other/result.mp4",
		"https://storage.example.test:9000/media/../other/result.mp4",
		"https://storage.example.test:9000/media/%2e%2e/result.mp4",
		"https://storage.example.test:9000/media/first%2fresult.mp4",
		"https://storage.example.test:9000/media/%252e%252e/result.mp4",
		"https://user:password@storage.example.test:9000/media/result.mp4",
		"https://storage.example.test:9000/media/",
		"/media/result.mp4",
	} {
		if err := c.DeleteURL(context.Background(), stored); !errors.Is(err, blob.ErrUntrustedObjectURL) {
			t.Fatal("untrusted deletion must return the sanitized URL-boundary error")
		}
	}
	if calls != 0 {
		t.Fatal("untrusted deletion issued an HTTP request")
	}
}

func TestDeleteURLPreservesFailuresAndCancellation(t *testing.T) {
	calls := 0
	c := deletionClient(t, func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: http.StatusForbidden, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`<Error><Code>AccessDenied</Code></Error>`)), Request: r}, nil
	})
	if err := c.DeleteURL(context.Background(), c.ObjectURL("results/test.mp4")); minioclient.ToErrorResponse(err).StatusCode != http.StatusForbidden {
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
