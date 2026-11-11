package handler

import (
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestImageUnexpectedErrorsDoNotClaimDefiniteRejectionOrExposeDatabaseDetails(t *testing.T) {
	response := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(response)
	imageError(ctx, errors.New("SQLSTATE fixture-private-database-detail"))
	if response.Code != 500 || !strings.Contains(response.Body.String(), `"code":"IMAGE_REQUEST_UNCERTAIN"`) || strings.Contains(response.Body.String(), "SQLSTATE") || strings.Contains(response.Body.String(), "private-database") {
		t.Fatalf("unsafe image error receipt: %d %s", response.Code, response.Body.String())
	}
}
