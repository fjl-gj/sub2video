package autodl

import (
	"context"
	"errors"

	"github.com/sbu2video/backend/internal/provider/video"
)

const H3AdapterCode = "autodl_h3_v1"

// H3Adapter bridges the AutoDL ComfyUI client to the generic video.Adapter contract.
type H3Adapter struct{}

func NewH3Adapter() *H3Adapter {
	return &H3Adapter{}
}

func (*H3Adapter) Code() string {
	return H3AdapterCode
}

func (*H3Adapter) SupportsExecutionType(executionType string) bool {
	return executionType == "workflow"
}

func (*H3Adapter) Submit(ctx context.Context, creds video.Credentials, executionType, target, apiVersion string, body map[string]any) (*video.SubmitResult, error) {
	client := New(creds.BaseURL, creds.Token, creds.AuthHeader)
	var (
		res *SubmitResult
		err error
	)
	if executionType == "api" {
		res, err = client.SubmitAPI(ctx, target, apiVersion, body)
	} else {
		res, err = client.Submit(ctx, target, body)
	}
	if err != nil {
		var submitErr *SubmitError
		if errors.As(err, &submitErr) {
			return nil, &video.SubmitError{
				Err:               submitErr.Err,
				Uncertain:         submitErr.Uncertain,
				ProviderRequestID: submitErr.ProviderRequestID,
			}
		}
		return nil, &video.SubmitError{Err: err, Uncertain: IsSubmitUncertain(err)}
	}
	return &video.SubmitResult{
		TaskID:    res.TaskID,
		Status:    res.Status,
		CreatedAt: res.CreatedAt,
		Raw:       res.Raw,
	}, nil
}

func (*H3Adapter) Query(ctx context.Context, creds video.Credentials, executionType, upstreamTaskID string) (*video.QueryResult, error) {
	client := New(creds.BaseURL, creds.Token, creds.AuthHeader)
	var (
		res *QueryResult
		err error
	)
	if executionType == "api" {
		res, err = client.QueryAPI(ctx, upstreamTaskID)
	} else {
		res, err = client.Query(ctx, upstreamTaskID)
	}
	if err != nil {
		return nil, err
	}
	items := make([]video.ResultItem, 0, len(res.Results))
	for _, it := range res.Results {
		items = append(items, video.ResultItem{
			URL:      it.URL,
			Type:     it.Type,
			FileType: it.FileType,
		})
	}
	return &video.QueryResult{
		TaskID:    res.TaskID,
		Status:    res.Status,
		Duration:  res.Duration,
		StartedAt: res.StartedAt,
		Results:   items,
		Raw:       res.Raw,
	}, nil
}
