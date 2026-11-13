package handler

import (
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/store"
)

func TestRemovedReplayHasExplicitFinalContract(t *testing.T) {
	err := fmt.Errorf("replay: %w", store.ErrTaskRemoved)
	status, code, message := clientCreationError(err)
	if status != 409 || code != "TASK_REMOVED" || message != store.ErrTaskRemoved.Error() {
		t.Fatalf("unexpected video contract %d %s %s", status, code, message)
	}
	writer := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(writer)
	imageError(ctx, err)
	if writer.Code != 409 || !strings.Contains(writer.Body.String(), `"code":"TASK_REMOVED"`) {
		t.Fatalf("unexpected image contract %d %s", writer.Code, writer.Body.String())
	}
	_, genericCode, _ := clientCreationError(errors.New("database unavailable"))
	if genericCode == "TASK_REMOVED" {
		t.Fatal("unconfirmed failure must not end pending recovery")
	}
}
